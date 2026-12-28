//! Commit notifications are hints backed by the durable change log. Shared
//! services publish after releasing storage locks; transports only deliver them.
use crate::{
    agent::models::{ObjectRef, WorkspaceBinding},
    record_documents::RecordTarget,
};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordHeadChange {
    pub binding: WorkspaceBinding,
    pub target: RecordTarget,
    pub request_id: String,
    pub head_revision: Option<u64>,
    pub metadata_revision: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommittedChanges {
    pub binding: WorkspaceBinding,
    pub request_id: String,
    pub seq: i64,
    pub changed_refs: Vec<ObjectRef>,
    pub reset_required: bool,
    #[serde(skip)]
    pub record_heads: Vec<RecordHeadChange>,
}
/// Capture the durable outbox under the same storage lock as the action. Once
/// the action commits, a notification read failure must not change its receipt;
/// consumers can still recover the authoritative log on focus/reconnect.
pub(crate) fn capture_committed<T>(
    binding: &WorkspaceBinding,
    db: &crate::db::Database,
    request_id: &str,
    action: impl FnOnce() -> crate::agent::errors::AgentResult<T>,
) -> crate::agent::errors::AgentResult<(
    crate::agent::errors::AgentResult<T>,
    Option<CommittedChanges>,
)> {
    let before = db.committed_change_watermark()?;
    let result = action();
    let changes = match db.committed_changes_since(binding, request_id, before) {
        Ok(changes) => changes,
        Err(error) => {
            eprintln!(
                "Committed change notification capture failed: {}",
                error.message
            );
            None
        }
    };
    Ok((result, changes))
}
/// Native GUI DTOs use anyhow and mutable database access. Capture committed
/// rows even when an action reports a later cleanup error; never publish rows
/// from a rolled-back transaction, or turn notification failure into write failure.
pub(crate) fn capture_native_committed<T>(
    binding: &WorkspaceBinding,
    db: &mut crate::db::Database,
    request_id: &str,
    action: impl FnOnce(&mut crate::db::Database) -> anyhow::Result<T>,
) -> anyhow::Result<(anyhow::Result<T>, Option<CommittedChanges>)> {
    let before = db
        .committed_change_watermark()
        .map_err(|e| anyhow::anyhow!(e.message))?;
    Ok(capture_native_committed_since(
        binding,
        db,
        request_id,
        Some(before),
        action,
    ))
}

/// Device stop and supervision must run even if the notification log is unreadable.
/// Authorization and revision checks remain the responsibility of the action.
pub(crate) fn capture_native_committed_best_effort<T>(
    binding: &WorkspaceBinding,
    db: &mut crate::db::Database,
    request_id: &str,
    action: impl FnOnce(&mut crate::db::Database) -> anyhow::Result<T>,
) -> (anyhow::Result<T>, Option<CommittedChanges>) {
    let before = match db.committed_change_watermark() {
        Ok(before) => Some(before),
        Err(error) => {
            eprintln!(
                "Committed change notification watermark failed: {}",
                error.message
            );
            None
        }
    };
    capture_native_committed_since(binding, db, request_id, before, action)
}

fn capture_native_committed_since<T>(
    binding: &WorkspaceBinding,
    db: &mut crate::db::Database,
    request_id: &str,
    before: Option<i64>,
    action: impl FnOnce(&mut crate::db::Database) -> anyhow::Result<T>,
) -> (anyhow::Result<T>, Option<CommittedChanges>) {
    let result = action(db);
    let changes =
        before.and_then(
            |before| match db.committed_changes_since(binding, request_id, before) {
                Ok(changes) => changes,
                Err(error) => {
                    eprintln!(
                        "Committed change notification capture failed: {}",
                        error.message
                    );
                    None
                }
            },
        );
    (result, changes)
}

pub(crate) trait CommittedChangePublisher {
    /// Delivery failure cannot undo a successful transaction. Consumers recover
    /// via changes.list, including after a lost notification or app restart.
    fn publish_committed(&self, changes: CommittedChanges);
}
impl CommittedChangePublisher for crate::AppState {
    fn publish_committed(&self, changes: CommittedChanges) {
        publish_to(&self.app_handle, changes);
    }
}

pub(crate) fn publish_to(handle: &tauri::AppHandle, changes: CommittedChanges) {
    use tauri::Emitter;
    for head in &changes.record_heads {
        let _ = handle.emit("record:head-changed", head);
    }
    let _ = handle.emit("mind:changed", &changes);
}

#[cfg(test)]
mod voice_stop_tests {
    use super::*;
    use crate::db::Database;

    fn binding() -> WorkspaceBinding {
        WorkspaceBinding {
            workspace_id: "w".into(),
            generation: "g".into(),
        }
    }

    #[test]
    fn voice_stop_runs_when_notification_watermark_is_unreadable() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("app.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let connection = rusqlite::Connection::open(path).unwrap();
        connection
            .execute_batch("ALTER TABLE agent_change_log RENAME TO unavailable_change_log")
            .unwrap();
        assert!(db.committed_change_watermark().is_err());
        let mut stopped = false;
        let (result, changes) =
            capture_native_committed_best_effort(&binding(), &mut db, "stop", |_| {
                stopped = true;
                Ok(())
            });
        result.unwrap();
        assert!(stopped);
        assert!(changes.is_none());
    }

    #[test]
    fn voice_stop_preserves_action_error_when_notification_watermark_is_unreadable() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("app.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let connection = rusqlite::Connection::open(path).unwrap();
        connection
            .execute_batch("ALTER TABLE agent_change_log RENAME TO unavailable_change_log")
            .unwrap();
        let (result, changes) =
            capture_native_committed_best_effort::<()>(&binding(), &mut db, "stale", |_| {
                Err(anyhow::anyhow!("voice session revision conflict"))
            });
        assert_eq!(
            result.unwrap_err().to_string(),
            "voice session revision conflict"
        );
        assert!(changes.is_none());
    }

    #[test]
    fn voice_stop_captures_committed_notifications_when_watermark_is_available() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("app.sqlite");
        let mut db = Database::open(&path, root.path(), None).unwrap();
        let connection = rusqlite::Connection::open(path).unwrap();
        let (result, changes) = capture_native_committed_best_effort(
            &binding(),
            &mut db,
            "stop",
            |_| {
                connection.execute("INSERT INTO agent_change_log(object_key,scope_key,operation,revision,created_at) VALUES ('w/workspace/todo/1','workspace','update','r','now')", []).unwrap();
                Ok(())
            },
        );
        result.unwrap();
        let changes = changes.unwrap();
        assert_eq!(changes.request_id, "stop");
        assert_eq!(changes.changed_refs.len(), 1);
    }
}
