//! An observed path is a hint. Only an unambiguous same-owner physical move
//! of an unchanged, independently archived file can change its stored location.
use super::*;

impl Database {
    pub(super) fn follow_external_move(
        &self,
        workspace: &str,
        project: Option<i64>,
        path: &Path,
    ) -> Result<Option<DirectoryFile>> {
        let identity = serde_json::to_string(&file_versions::path_identity(path)?)?;
        let Some(id) = self
            .conn
            .query_row(
                "SELECT document_id FROM project_directory_files WHERE physical_identity=?1",
                [&identity],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
        else {
            return Ok(None);
        };
        let object = ObjectRef {
            workspace_id: workspace.into(),
            scope: crate::db::file_scope::scope(project),
            kind: ObjectKind::File,
            id: id.to_string(),
        };
        let _project = self.file_project_lock(project, false)?;
        let _file = self.file_version_lock(id)?;
        let (document, root) = self.directory_target(&object)?;
        let old = Path::new(&document.managed_path);
        if old == path
            || document.storage_mode != "project_directory"
            || physical_alias_possible(path)?
            || !matches!(document.health.as_str(), "normal" | "missing")
            || self.directory_has_pending_write(id)?
        {
            return Ok(None);
        }
        self.file_working_require_recovered(id).map_err(|e| anyhow!(e.message))?;
        let pending = self.working_state(id).map_err(|e| anyhow!(e.message))?.filter(|s| s.pending);
        if let Some(state) = &pending {
            if serde_json::to_string(&state.identity)? != identity {
                return Ok(None);
            }
        }
        let original = file_versions::relative(&root, old)?.replace('\\', "/");
        business_path(&root, &original)?;
        let moved = file_versions::relative(&root, path)?.replace('\\', "/");
        business_path(&root, &moved)?;
        self.directory_require_no_pending(path, project)?;
        // Case-only renames on insensitive volumes may still resolve the old
        // spelling. Only accept the actual directory entry's spelling.
        let old_is_gone = || -> Result<bool> {
            match fs::symlink_metadata(old) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
                Err(e) => Err(e.into()),
                Ok(_) => Ok(old.canonicalize()? == path.canonicalize()?
                    && old != path
                    && path.canonicalize()?.file_name() == path.file_name()),
            }
        };
        if !old_is_gone()? {
            return Ok(None);
        }
        let current = self.directory_projection(&object)?;
        let Some(archived) = current.content_hash.as_deref() else {
            return Ok(None);
        };
        let hash = pending.as_ref().map_or(archived, |state| state.hash.as_str());
        let limit = crate::file_text_patch::MAX_FILE_BYTES as u64;
        if fs::metadata(path)?.len() > limit || file_versions::checksum(path)? != hash {
            return Ok(None);
        }

        // A directory rename moves its hidden snapshot directory as well.
        // Rebase only this File's verified snapshots, never a path prefix.
        let history = Path::new(&document.history_dir_path);
        let next_history = self.history_dir_path_for(path, id);
        file_versions::relative(&self.workspace_root, history)?;
        let rebase = match fs::symlink_metadata(history) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => false,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => true,
            Err(e) => return Err(e.into()),
            _ => return Ok(None),
        };
        let mut snapshots = Vec::new();
        if rebase {
            file_versions::relative(&root, &next_history)?;
            let mut statement = self.conn.prepare(
                "SELECT v.id,v.managed_path,h.content_hash FROM document_versions v
                 LEFT JOIN source_file_version_hashes h ON h.document_version_id=v.id
                 WHERE v.document_id=?1 ORDER BY v.version_number DESC LIMIT 257",
            )?;
            let rows = statement.query_map([id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            })?;
            let mut remaining = limit;
            for row in rows {
                let (version, previous, expected) = row?;
                if snapshots.len() >= 256 {
                    return Ok(None);
                }
                let prior = self.decode_path_ref(&previous);
                if prior.parent() != Some(history) {
                    return Ok(None);
                }
                let next = next_history.join(prior.file_name().unwrap());
                file_versions::relative(&root, &next)?;
                let Ok(metadata) = fs::symlink_metadata(&next) else {
                    return Ok(None);
                };
                if !metadata.is_file()
                    || metadata.len() > remaining
                    || physical_alias_possible(&next)?
                {
                    return Ok(None);
                }
                remaining -= metadata.len();
                if expected.as_deref() != Some(file_versions::checksum(&next)?.as_str()) {
                    return Ok(None);
                }
                snapshots.push((version, previous, self.encode_path_ref(&next)));
            }
            if snapshots.is_empty() {
                return Ok(None);
            }
        } else if !self.directory_has_frozen_head(&document)? {
            return Ok(None);
        }

        let _identities = self.file_storage_lock("file-import-identities", 1, true)?;
        let _permit = self.file_commit_permit().map_err(|e| anyhow!(e.message))?;
        let tx = rusqlite::Transaction::new_unchecked(
            &self.conn,
            rusqlite::TransactionBehavior::Immediate,
        )?;
        self.directory_unclaimed(path, &object)?;
        self.directory_baseline(&object, current.version_number, archived)?;
        if !old_is_gone()?
            || physical_alias_possible(path)?
            || serde_json::to_string(&file_versions::path_identity(path)?)? != identity
            || file_versions::checksum(path)? != hash
        {
            return Err(failure(
                "source_changed",
                "文件在核对位置期间发生变化，请重新核对。",
            ));
        }
        business_path(&root, &moved)?;
        for (version, previous, next) in snapshots {
            if tx.execute("UPDATE document_versions SET managed_path=?1 WHERE id=?2 AND document_id=?3 AND managed_path=?4",
                params![next, version, id, previous])? != 1 {
                return Err(failure("revision_conflict", "历史位置已变化，请重新核对。"));
            }
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| failure("invalid_path", "无效的文件名"))?;
        let changed = tx.execute(
            "UPDATE documents SET managed_path=?1,history_dir_path=?2,name=?3,base_name=?3,mime_type=?4,health='normal',updated_at=?5
             WHERE id=?6 AND managed_path=?7 AND current_version_number=?8 AND project_id IS ?9",
            params![self.encode_path_ref(path),self.encode_path_ref(if rebase { &next_history } else { history }),name,
                mime_guess::from_path(path).first_or_octet_stream().essence_str(),super::super::now_iso(),id,
                self.encode_path_ref(old),current.version_number,project])?;
        if changed != 1 || tx.execute("UPDATE project_directory_files SET state='ready',reason=NULL WHERE document_id=?1 AND physical_identity=?2",
            params![id,identity])? != 1 {
            return Err(failure("revision_conflict", "文件归属或身份已变化，请重新核对。"));
        }
        self.directory_change(&tx, &object, "file.directory.move", hash)?;
        tx.commit()?;
        Ok(Some(self.directory_projection(&object)?))
    }
}

impl Database {
    pub(super) fn has_registered_descendant(
        &self,
        project: Option<i64>,
        path: &Path,
    ) -> Result<bool> {
        let prefix = self.encode_path_ref(path);
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM documents WHERE project_id IS ?1 AND storage_mode='project_directory'
             AND managed_path>=?2 AND managed_path<?3)",
            params![project, format!("{prefix}/"), format!("{prefix}0")], |row| row.get(0),
        )?)
    }

    pub(super) fn observe_missing_page(
        &self,
        root: &Path,
        project: Option<i64>,
        start: &str,
        after: &mut i64,
        scan: &mut DirectoryScan,
    ) -> Result<bool> {
        if !fs::symlink_metadata(root)?.is_dir() {
            return Err(failure("invalid_path", "文件根目录暂不可用"));
        }
        let mut statement = self.conn.prepare(
            "SELECT id,managed_path FROM agent_visible_files WHERE project_id IS ?1 AND id>?2
             AND storage_mode='project_directory' AND health!='missing' ORDER BY id LIMIT 128",
        )?;
        let rows = statement.query_map(params![project, *after], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut count = 0;
        let prefix = root.join(start);
        for row in rows {
            let (id, stored) = row?;
            count += 1;
            *after = id;
            let path = self.decode_path_ref(&stored);
            if !path.starts_with(&prefix) || !path.file_name().and_then(|n| n.to_str()).is_some_and(is_project_document) {
                continue;
            }
            let Ok(relative) = path.strip_prefix(root) else {
                continue;
            };
            let relative = relative.to_string_lossy().replace('\\', "/");
            let check =
                business_path(root, &relative).and_then(|trusted| {
                    match fs::symlink_metadata(trusted) {
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
                        Err(e) => Err(e.into()),
                        Ok(_) => Ok(false),
                    }
                });
            match check {
                Ok(true) => scan.observed.push(relative),
                Ok(false) => (),
                Err(error) => scan.failures.push(ScanFailure {
                    relative_path: relative,
                    reason: error.to_string(),
                }),
            }
        }
        Ok(count < 128)
    }
}
