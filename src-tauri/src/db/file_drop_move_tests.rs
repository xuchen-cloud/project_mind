use super::*;
use crate::agent::access::{Caller, ScopeGrant};

struct Fixture {
    _root: tempfile::TempDir,
    external: tempfile::TempDir,
    db: Database,
    binding: WorkspaceBinding,
    request: RequestContext,
    root: PathBuf,
}
fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let (meta, paths) = crate::workspace::create_workspace(root.path(), "password").unwrap();
    let mut db = Database::open(&paths.db_path, root.path(), None).unwrap();
    db.bind_file_commit_fence(std::sync::Arc::new(
        crate::workspace_commit_fence::WorkspaceCommitFence::new(),
    ));
    let binding = WorkspaceBinding {
        workspace_id: meta.workspace_id,
        generation: "copy-to".into(),
    };
    let request = RequestContext {
        binding: binding.clone(),
        request_id: "copy-to".into(),
        caller: Caller::Gui,
        scope_grant: ScopeGrant {
            workspace_id: binding.workspace_id.clone(),
            workspace_content: true,
            project_ids: vec![],
            operations: vec![
                "content.create".into(),
                "file.update".into(),
                "source.read".into(),
            ],
            object_keys: None,
        },
    };
    let files = db.ensure_file_scope_root(None).unwrap();
    Fixture {
        _root: root,
        external,
        db,
        binding,
        request,
        root: files,
    }
}
fn target(f: &Fixture, source: &Path, parent: &str, name: &str) -> DropTarget {
    DropTarget::CopyTo {
        owner: None,
        name: name.into(),
        parent_relative: parent.into(),
        parent_identity: crate::db::file_drop_plan::source_stamp(&f.root.join(parent)).unwrap(),
        source_stamp: crate::db::file_drop_plan::source_stamp(source).unwrap(),
    }
}
struct NoTrash;
impl SourceTrash for NoTrash {
    fn trash(&self, _: &Path) -> anyhow::Result<()> {
        panic!("Copy must retain its source")
    }
}

struct IsolatedTrash(PathBuf);
impl SourceTrash for IsolatedTrash {
    fn trash(&self, path: &Path) -> anyhow::Result<()> {
        fs::rename(path, &self.0)?;
        Ok(())
    }
}
struct InterruptedTrash;
impl SourceTrash for InterruptedTrash {
    fn trash(&self, _: &Path) -> anyhow::Result<()> {
        panic!("simulated interruption before Trash")
    }
}
fn planned(f: &Fixture, source: &Path) -> crate::db::file_drop_plan::DropPlan {
    f.db.file_drop_plan_bound(&f.binding, None, "", vec![source.to_string_lossy().into()])
        .unwrap()
}
#[test]
fn reviewed_external_move_requires_top_level_proof_and_recycles_once_after_commit() {
    let mut f = fixture();
    let source = f.external.path().join("move.txt");
    fs::write(&source, b"captured").unwrap();
    let source = source.canonicalize().unwrap();
    let plan = planned(&f, &source);
    let entry = &plan.entries[0];
    assert!(entry.can_move);
    let copy = target(&f, &source, "", "move.txt");
    assert!(f
        .db
        .file_drop_prepare(
            &f.request,
            &f.binding,
            &source,
            copy.clone(),
            Some(SourceDisposition::Move)
        )
        .is_err());
    let intent =
        f.db.file_drop_prepare_checked(
            &f.request,
            &f.binding,
            &source,
            copy,
            Some(SourceDisposition::Move),
            None,
            entry.move_proof.clone(),
        )
        .unwrap();
    let trashed = f.external.path().join("isolated-trash");
    let result =
        f.db.file_drop_commit(
            &f.request,
            &f.binding,
            &intent.intent_id,
            &IsolatedTrash(trashed.clone()),
        )
        .unwrap();
    assert!(result.cleanup_warning.is_none());
    let recycle = result.recycle_name.as_deref().unwrap();
    assert!(recycle.ends_with("move.txt"));
    assert!(!recycle.starts_with('.'));
    assert!(!source.exists());
    assert_eq!(fs::read(trashed).unwrap(), b"captured");
    assert_eq!(
        fs::read(
            f.db.document_record(result.document_id)
                .unwrap()
                .managed_path
        )
        .unwrap(),
        b"captured"
    );
    let replay =
        f.db.file_drop_commit(&f.request, &f.binding, &intent.intent_id, &NoTrash)
            .unwrap();
    assert_eq!(replay.document_id, result.document_id);
    assert_eq!(replay.recycle_name, result.recycle_name);
    let confirmed =
        f.db.file_drop_committed(&f.request, &f.binding, &intent.intent_id)
            .unwrap()
            .unwrap();
    assert_eq!(confirmed.recycle_name, result.recycle_name);
}
#[test]
fn move_preflight_excludes_directories_descendants_workspace_and_hard_links() {
    let f = fixture();
    let folder = f.external.path().join("folder");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("child.txt"), b"child").unwrap();
    let plan = planned(&f, &folder.canonicalize().unwrap());
    assert!(plan
        .entries
        .iter()
        .all(|e| !e.can_move && e.move_proof.is_none()));
    let folder = folder.canonicalize().unwrap();
    let combined =
        f.db.file_drop_plan_bound(
            &f.binding,
            None,
            "",
            vec![
                folder.join("child.txt").to_string_lossy().into(),
                folder.to_string_lossy().into(),
            ],
        )
        .unwrap();
    assert!(combined.entries.iter().all(|e| !e.can_move));
    fs::write(f.root.join("internal.txt"), b"internal").unwrap();
    assert!(!planned(&f, &f.root.join("internal.txt").canonicalize().unwrap()).entries[0].can_move);
    #[cfg(unix)]
    {
        let alias = f.external.path().join("alias.txt");
        fs::hard_link(f.root.join("internal.txt"), &alias).unwrap();
        assert!(!planned(&f, &alias.canonicalize().unwrap()).entries[0].can_move);
        let link = f.external.path().join("link.txt");
        std::os::unix::fs::symlink(folder.join("child.txt"), &link).unwrap();
        assert!(!planned(&f, &link).entries[0].can_move);
    }
}
#[test]
fn interrupted_move_returns_quarantine_without_repeating_trash_or_overwriting_new_source() {
    for occupied in [false, true] {
        let mut f = fixture();
        let source = f.external.path().join("move.txt");
        fs::write(&source, b"saved").unwrap();
        let source = source.canonicalize().unwrap();
        let plan = planned(&f, &source);
        let copy = target(&f, &source, "", "move.txt");
        let intent =
            f.db.file_drop_prepare_checked(
                &f.request,
                &f.binding,
                &source,
                copy,
                Some(SourceDisposition::Move),
                None,
                plan.entries[0].move_proof.clone(),
            )
            .unwrap();
        assert!(
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f.db.file_drop_commit(
                &f.request,
                &f.binding,
                &intent.intent_id,
                &InterruptedTrash
            )))
            .is_err()
        );
        let payload: String =
            f.db.conn
                .query_row(
                    "SELECT payload FROM file_drop_intents WHERE id=?1",
                    [&intent.intent_id],
                    |r| r.get(0),
                )
                .unwrap();
        let quarantine: PathBuf = serde_json::from_str::<serde_json::Value>(&payload).unwrap()
            ["quarantine"]
            .as_str()
            .unwrap()
            .into();
        assert!(quarantine.exists());
        if occupied {
            fs::write(&source, b"new user file").unwrap();
        }
        let mut reopened = f.binding.clone();
        reopened.generation = "reopened".into();
        let mut request = f.request.clone();
        request.binding = reopened.clone();
        let reports =
            f.db.file_drop_recover_interrupted(&request, &reopened, None)
                .unwrap();
        assert_eq!(reports.len(), 1);
        assert_eq!(Path::new(&reports[0].source_path), source);
        assert!(f
            .db
            .file_drop_recover_interrupted(&request, &reopened, None)
            .unwrap()
            .is_empty());
        let replay =
            f.db.file_drop_commit(&f.request, &f.binding, &intent.intent_id, &NoTrash)
                .unwrap();
        assert_eq!(reports[0].result.cleanup_warning, replay.cleanup_warning);
        assert!(replay
            .cleanup_warning
            .as_ref()
            .unwrap()
            .contains(if occupied { "隔离" } else { "归还" }));
        assert_eq!(
            fs::read(&source).unwrap(),
            if occupied {
                b"new user file".as_slice()
            } else {
                b"saved".as_slice()
            }
        );
        assert_eq!(quarantine.exists(), occupied);
    }
}
#[test]
fn reviewed_same_bytes_move_keeps_external_source() {
    let mut f = fixture();
    let source = f.external.path().join("offer.md");
    fs::write(&source, b"same").unwrap();
    let source = source.canonicalize().unwrap();
    let copy = target(&f, &source, "", "offer.md");
    let first =
        f.db.file_drop_prepare(&f.request, &f.binding, &source, copy, None)
            .unwrap();
    f.db.file_drop_commit(&f.request, &f.binding, &first.intent_id, &NoTrash)
        .unwrap();
    let plan = planned(&f, &source);
    let entry = &plan.entries[0];
    let update = entry.conflict.as_ref().unwrap().update.clone().unwrap();
    let mut request = f.request.clone();
    request.request_id = "reviewed-update".into();
    let intent =
        f.db.file_drop_prepare_checked(
            &request,
            &f.binding,
            &source,
            update,
            Some(SourceDisposition::Move),
            Some(entry.source_stamp.clone()),
            entry.move_proof.clone(),
        )
        .unwrap();
    let result =
        f.db.file_drop_commit(&request, &f.binding, &intent.intent_id, &NoTrash)
            .unwrap();
    assert!(result.no_change);
    assert!(source.exists());
}

#[test]
fn reviewed_changed_update_moves_only_after_new_version_is_persisted() {
    let mut f = fixture();
    let source = f.external.path().join("offer.md");
    fs::write(&source, b"original").unwrap();
    let source = source.canonicalize().unwrap();
    let copy = target(&f, &source, "", "offer.md");
    let first =
        f.db.file_drop_prepare(&f.request, &f.binding, &source, copy, None)
            .unwrap();
    let original =
        f.db.file_drop_commit(&f.request, &f.binding, &first.intent_id, &NoTrash)
            .unwrap();
    fs::write(&source, b"new version").unwrap();
    let plan = planned(&f, &source);
    let entry = &plan.entries[0];
    assert!(entry.can_move);
    let update = entry.conflict.as_ref().unwrap().update.clone().unwrap();
    let mut request = f.request.clone();
    request.request_id = "changed-reviewed-update".into();
    let intent =
        f.db.file_drop_prepare_checked(
            &request,
            &f.binding,
            &source,
            update,
            Some(SourceDisposition::Move),
            Some(entry.source_stamp.clone()),
            entry.move_proof.clone(),
        )
        .unwrap();
    let trashed = f.external.path().join("isolated-update-trash");
    let result =
        f.db.file_drop_commit(
            &request,
            &f.binding,
            &intent.intent_id,
            &IsolatedTrash(trashed.clone()),
        )
        .unwrap();
    assert_eq!(result.document_id, original.document_id);
    assert_eq!(result.version_number, 2);
    assert!(result.cleanup_warning.is_none());
    assert!(!source.exists());
    assert_eq!(fs::read(trashed).unwrap(), b"new version");
    assert_eq!(
        fs::read(
            f.db.document_record(result.document_id)
                .unwrap()
                .managed_path
        )
        .unwrap(),
        b"new version"
    );
}

#[test]
fn reviewed_move_keeps_replaced_source_and_audits_the_captured_destination() {
    let mut f = fixture();
    let source = f.external.path().join("captured.txt");
    fs::write(&source, b"captured").unwrap();
    let source = source.canonicalize().unwrap();
    let plan = planned(&f, &source);
    let copy = target(&f, &source, "", "captured.txt");
    let prepared =
        f.db.file_drop_prepare_checked(
            &f.request,
            &f.binding,
            &source,
            copy,
            Some(SourceDisposition::Move),
            None,
            plan.entries[0].move_proof.clone(),
        )
        .unwrap();
    fs::rename(&source, source.with_extension("saved")).unwrap();
    fs::write(&source, b"replacement").unwrap();
    let result =
        f.db.file_drop_commit(&f.request, &f.binding, &prepared.intent_id, &NoTrash)
            .unwrap();
    assert!(result.cleanup_warning.is_some());
    assert_eq!(fs::read(&source).unwrap(), b"replacement");
    assert_eq!(fs::read(f.root.join("captured.txt")).unwrap(), b"captured");
}
