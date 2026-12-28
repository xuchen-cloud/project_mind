//! Same-owner navigation moves. The caller chooses a directory, never an
//! arbitrary destination filename. Occupied names produce new suggestions.
use super::{
    file_drop_plan::{key, parent_path, source_stamp, suggestion},
    file_versions,
    project_directory_files::{business_path, ReviewedFileMove},
    Database,
};
use crate::agent::models::{ObjectKind, ObjectRef, WorkspaceBinding};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, fs, path::Path};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MoveSource {
    document_id: i64,
    source_relative: String,
    expected_version_number: u32,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveEntry {
    source: MoveSource,
    operation: Option<ReviewedFileMove>,
    renamed: bool,
    problem: Option<String>,
}

impl Database {
    pub(crate) fn plan_file_moves(
        &self,
        binding: &WorkspaceBinding,
        owner: Option<i64>,
        parent: &str,
        sources: Vec<MoveSource>,
    ) -> Result<Vec<MoveEntry>> {
        if self.native_workspace_id.as_deref() != Some(&binding.workspace_id) {
            bail!("工作区已切换，请重新拖动。");
        }
        if sources.is_empty() || sources.len() > 4096 {
            bail!("一次可移动 1 至 4096 个文件。");
        }
        let root = self.file_scope_root(owner)?;
        let destination = parent_path(self, owner, parent)?;
        let parent_identity = source_stamp(&destination)?;
        // A missing registered head still owns its location.
        let mut occupied = HashSet::new();
        let mut statement = self
            .conn
            .prepare("SELECT managed_path FROM documents WHERE project_id IS ?1")?;
        for path in statement.query_map([owner], |row| row.get::<_, String>(0))? {
            let path = self.decode_path_ref(&path?);
            if path.parent() == Some(&destination) {
                if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                    occupied.insert(key(name));
                }
            }
        }
        drop(statement);
        let mut reserved = occupied.clone();
        reserved.extend(
            sources
                .iter()
                .map(|s| key(s.source_relative.rsplit('/').next().unwrap())),
        );
        let mut seen = HashSet::new();
        let mut entries = Vec::with_capacity(sources.len());
        for source in sources {
            let planned = (|| -> Result<(ReviewedFileMove, bool)> {
                if !seen.insert(source.document_id) {
                    bail!("同一个文件只需移动一次。");
                }
                let live = business_path(&root, &source.source_relative)?;
                let from = live.parent().ok_or_else(|| anyhow!("无法识别源目录。"))?;
                let source_parent_identity = source_stamp(from)?;
                if source_parent_identity == parent_identity {
                    bail!("文件已在此目录。");
                }
                let name = live
                    .file_name()
                    .and_then(|s| s.to_str())
                    .ok_or_else(|| anyhow!("文件名无效。"))?;
                let id = source.document_id;
                let doc = self.document_record(id)?;
                if doc.project_id != owner
                    || Path::new(&doc.managed_path) != live
                    || doc.current_version_number != i64::from(source.expected_version_number)
                    || doc.health != "normal"
                {
                    bail!("文件位置或版本已变化，请刷新列表后重新拖动。");
                }
                super::agent_file_undo::require_file_visible(&self.conn, id)
                    .map_err(|e| anyhow!(e.message))?;
                let object = ObjectRef {
                    workspace_id: binding.workspace_id.clone(),
                    scope: super::file_scope::scope(owner),
                    kind: ObjectKind::File,
                    id: id.to_string(),
                };
                if self.directory_has_pending_write(id)? {
                    bail!("此文件有未完成的操作，请先核对之前的结果。");
                }
                if self.conn.query_row("SELECT EXISTS(SELECT 1 FROM file_working_sessions WHERE document_id=?1 AND generation=?2)",params![id,binding.generation],|row|row.get::<_,bool>(0))? {
                    bail!("请先保存并关闭文件编辑器，再重新检查。");
                }
                self.file_working_require_recovered(id)
                    .map_err(|_| anyhow!("请先恢复未完成的保存，再重新检查。"))?;
                let row:Option<(String,String,String)>=self.conn.query_row(
                    "SELECT p.physical_identity,p.state,h.content_hash FROM project_directory_files p JOIN document_versions v ON v.document_id=p.document_id JOIN source_file_version_hashes h ON h.document_version_id=v.id WHERE p.document_id=?1 AND v.version_number=?2",
                    params![id,source.expected_version_number],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
                let (physical, state, hash) =
                    row.ok_or_else(|| anyhow!("请先在文件列表核对当前版本。"))?;
                let hash = self.working_state(id).map_err(|e| anyhow!(e.message))?
                    .filter(|s| s.pending).map_or(hash, |s| s.hash);
                let stamp = source_stamp(&live)?;
                if fs::metadata(&live)?.len() > crate::file_content::MAX_CONTENT
                    || serde_json::to_string(&file_versions::path_identity(&live)?)? != physical
                    || file_versions::checksum(&live)? != hash
                {
                    bail!("文件已被外部修改或替换，请先刷新并核对版本。");
                }
                if doc.storage_mode != "project_directory" {
                    // Freeze the registered import before moving the live path.
                    // Never register a new path or replace a stale source here.
                    let frozen = self.project_file_resolve(&object)?;
                    if frozen.relative_path != source.source_relative
                        || frozen.state != "ready"
                        || frozen.version_number != source.expected_version_number
                        || frozen.content_hash.as_ref() != Some(&hash)
                    {
                        bail!("原始版本未能安全保留，请先核对文件。");
                    }
                } else if state != "ready" {
                    bail!("文件尚未就绪，请核对文件关联后重试。");
                }
                let collision = occupied.contains(&key(name))
                    || match fs::symlink_metadata(destination.join(name)) {
                        Ok(_) => true,
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
                        Err(error) => return Err(error.into()),
                    };
                let chosen = if collision {
                    suggestion(&destination, name, &mut reserved, false)?
                } else {
                    name.to_owned()
                };
                occupied.insert(key(&chosen));
                let target_relative = if parent.is_empty() {
                    chosen
                } else {
                    format!("{parent}/{chosen}")
                };
                Ok((
                    ReviewedFileMove {
                        object,
                        generation: binding.generation.clone(),
                        source_relative: source.source_relative.clone(),
                        target_relative,
                        source_stamp: stamp,
                        source_parent_identity,
                        target_parent_identity: parent_identity.clone(),
                        expected_version_number: source.expected_version_number,
                        expected_content_hash: hash,
                    },
                    collision,
                ))
            })();
            entries.push(match planned {
                Ok((operation, renamed)) => MoveEntry {
                    source,
                    operation: Some(operation),
                    renamed,
                    problem: None,
                },
                Err(error) => MoveEntry {
                    source,
                    operation: None,
                    renamed: false,
                    problem: Some(format!("无法移动。{error}")),
                },
            });
        }
        Ok(entries)
    }
}
#[cfg(test)]
#[path = "file_move_plan_tests.rs"]
mod tests;
