//! Read-only accounting of registered files, archive bytes and recovery payloads.
//! Retention reasons overlap. This is never authorization to remove a version.
use super::{file_owner_move::io, file_versions, Database};
use crate::agent::{
    access::RequestContext,
    errors::{AgentResult, ErrorCode},
    models::WorkspaceBinding,
};
use rusqlite::params;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileStorageReport {
    document_count: u64,
    version_count: u64,
    original_bytes: u64,
    history_bytes: u64,
    working_bytes: u64,
    missing_count: u64,
    unavailable_count: u64,
    shared_count: u64,
    current_count: u64,
    important_count: u64,
    named_count: u64,
    referenced_count: u64,
    recovery_count: u64,
    other_count: u64,
}

#[derive(Default)]
struct FileStatus {
    current: i64,
    recovery: bool,
    versions: u64,
    unmarked: u64,
}

#[derive(Default)]
struct Accounting {
    identities: HashSet<String>,
    failures: HashSet<PathBuf>,
    report: FileStorageReport,
}
impl Accounting {
    fn measure(&mut self, root: &Path, path: PathBuf, original: bool) -> bool {
        let inspect = || -> anyhow::Result<Option<(String, u64)>> {
            file_versions::relative(root, &path)?;
            match std::fs::symlink_metadata(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(e.into()),
                Ok(meta) if !meta.is_file() => anyhow::bail!("文件路径不是普通文件"),
                _ => (),
            }
            let file = crate::source_file_snapshot::open_regular(&path)
                .map_err(|e| anyhow::anyhow!(e.message))?;
            Ok(Some((
                serde_json::to_string(&file_versions::identity(&file)?)?,
                file.metadata()?.len(),
            )))
        };
        match inspect() {
            Ok(Some((identity, len))) => {
                if !self.identities.insert(identity) {
                    self.report.shared_count += 1;
                } else if original {
                    self.report.original_bytes += len;
                } else {
                    self.report.history_bytes += len;
                }
                true
            }
            failure => {
                if self.failures.insert(path) {
                    if failure.is_err() {
                        self.report.unavailable_count += 1;
                    } else {
                        self.report.missing_count += 1;
                    }
                }
                false
            }
        }
    }
}

// Match stable document IDs across prior owner aliases. A retained evidence
// reference may outlive the current edge or the original project association.
fn references(
    conn: &rusqlite::Connection,
    workspace: &str,
    owner: Option<i64>,
) -> rusqlite::Result<HashSet<(i64, String)>> {
    let mut query = conn.prepare(
        "WITH owners(id,scope) AS (
            SELECT id,?3 FROM documents WHERE project_id IS ?2
            UNION ALL SELECT a.document_id,a.scope_key FROM file_owner_aliases a
              JOIN documents d ON a.document_id=d.id WHERE d.project_id IS ?2
        ), retained(json) AS (
            SELECT document_snapshot FROM record_versions
            UNION ALL SELECT source_ref_json FROM agent_evidence
            UNION ALL SELECT sources_json FROM agent_outputs
        ), refs(id,scope,revision) AS (
            SELECT json_extract(node.value,'$.object.id'),
              CASE json_extract(node.value,'$.object.scope.kind')
                WHEN 'workspace' THEN 'workspace'
                WHEN 'project' THEN 'project:'||json_extract(node.value,'$.object.scope.projectId') END,
              json_extract(node.value,'$.revision')
            FROM retained,json_tree(retained.json) AS node
            WHERE node.type='object' AND json_extract(node.value,'$.object.kind')='file'
              AND json_extract(node.value,'$.object.workspaceId')=?1
              AND json_extract(node.value,'$.fileVersion')>0
              AND json_type(node.value,'$.revision')='text'
        )
        SELECT owners.id,refs.revision FROM refs JOIN owners ON refs.id=owners.id AND refs.scope=owners.scope
        UNION ALL
        SELECT owners.id,e.target_revision FROM owners JOIN content_reference_edges e
          ON e.target_object_key=?1||'/'||owners.scope||'/file/'||owners.id
          WHERE e.target_revision IS NOT NULL",
    )?;
    let rows = query.query_map(
        params![workspace, owner, super::file_scope::scope(owner).key()],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    rows.collect()
}

impl Database {
    pub(crate) fn file_storage_preview(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        owner: Option<i64>,
    ) -> AgentResult<FileStorageReport> {
        self.file_flow_gui(request, binding)?;
        let scope = super::file_scope::scope(owner);
        request.authorize(binding, &scope, "source.read")?;
        request.require_scope_context()?;
        self.source_live_scope(&scope)?;
        let mut accounting = Accounting::default();
        let tx = self.conn.unchecked_transaction().map_err(io)?;
        let mut documents = HashMap::new();
        let mut query=tx.prepare(
            "SELECT d.id,d.managed_path,d.current_version_number,
                    coalesce(length(w.bytes),0)+coalesce((SELECT sum(length(bytes)) FROM file_working_sessions WHERE document_id=d.id),0),
                    w.journal IS NOT NULL OR coalesce(json_extract(w.state,'$.pending'),0) OR d.health!='normal'
             FROM documents d LEFT JOIN file_working_contents w ON w.document_id=d.id
             WHERE d.project_id IS ?1 AND d.storage_mode!='managed_note_image'").map_err(io)?;
        let rows = query
            .query_map([owner], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, bool>(4)?,
                ))
            })
            .map_err(io)?;
        for row in rows {
            let (id, stored, current, work, recovery) = row.map_err(io)?;
            if let Err(error) = super::agent_file_undo::require_file_visible(&tx, id) {
                if error.code == ErrorCode::ObjectWithdrawn {
                    continue;
                }
                return Err(error);
            }
            let readable =
                accounting.measure(&self.workspace_root, self.decode_path_ref(&stored), true);
            accounting.report.working_bytes += u64::try_from(work).map_err(io)?;
            documents.insert(
                id,
                FileStatus {
                    current,
                    recovery: recovery || !readable,
                    ..Default::default()
                },
            );
        }
        drop(query);
        accounting.report.document_count = documents.len() as u64;
        if documents.is_empty() {
            return Ok(accounting.report);
        }
        let fixed = references(&tx, &binding.workspace_id, owner).map_err(io)?;
        let mut query = tx
            .prepare(
                "SELECT v.document_id,v.version_number,v.managed_path,v.is_important,
                    length(trim(coalesce(v.display_name,'')))>0,h.content_hash
             FROM document_versions v JOIN documents d ON d.id=v.document_id
             LEFT JOIN source_file_version_hashes h ON h.document_version_id=v.id
             WHERE d.project_id IS ?1",
            )
            .map_err(io)?;
        let rows = query
            .query_map([owner], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, bool>(3)?,
                    r.get::<_, bool>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(io)?;
        for row in rows {
            let (id, number, path, important, named, hash) = row.map_err(io)?;
            let Some(status) = documents.get_mut(&id) else {
                continue;
            };
            let readable =
                accounting.measure(&self.workspace_root, self.decode_path_ref(&path), false);
            let current = number == status.current;
            status.versions += 1;
            status.recovery |= !readable
                || hash
                    .as_deref()
                    .is_none_or(|value| !file_versions::valid_hash(value));
            let referenced = hash.is_some_and(|value| fixed.contains(&(id, value)));
            let report = &mut accounting.report;
            report.version_count += 1;
            report.current_count += u64::from(current);
            report.named_count += u64::from(named);
            report.important_count += u64::from(important);
            report.referenced_count += u64::from(referenced);
            status.unmarked += u64::from(!(current || named || important || referenced));
        }
        for status in documents.values() {
            if status.recovery {
                accounting.report.recovery_count += status.versions;
            } else {
                accounting.report.other_count += status.unmarked;
            }
        }
        drop(query);
        tx.commit().map_err(io)?;
        Ok(accounting.report)
    }
}
#[cfg(test)]
#[path = "file_storage_preview_tests.rs"]
mod tests;
