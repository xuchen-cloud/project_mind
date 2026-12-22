use super::*;
use crate::db::project_directory_changes::directory_identity;

impl Database {
    pub(in crate::db) fn directory_has_pending_write(&self, id: i64) -> Result<bool> {
        for table in [
            "project_directory_moves",
            "project_directory_metadata_intents",
            "project_directory_restores",
        ] {
            let exists: bool = self.conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                [table],
                |r| r.get(0),
            )?;
            if exists
                && self.conn.query_row(
                    &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE document_id=?1)"),
                    [id],
                    |r| r.get::<_, bool>(0),
                )?
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub(crate) fn project_file_recover_missing(
        &self,
        object: &ObjectRef,
        expected_version_number: u32,
        expected_content_hash: &str,
    ) -> Result<DirectoryFile> {
        let (project, id) = file_id(object)?;
        let _project = self.file_project_lock(project, false)?;
        let _file = self.file_version_lock(id)?;
        let _identities = self.file_storage_lock("file-import-identities", 1, true)?;
        let _permit = self
            .file_commit_permit()
            .map_err(|e| failure("ownership_mismatch", &e.message))?;
        let document =
            self.directory_baseline(object, expected_version_number, expected_content_hash)?;
        let (_, root) = self.directory_target(object)?;
        let current = self.directory_projection(object)?;
        if document.storage_mode != "project_directory"
            || document.health != "missing"
            || current.state != "missing"
        {
            return Err(failure(
                "source_not_ready",
                "Only a confirmed missing File can be recovered",
            ));
        }
        self.file_working_require_archived(id)
            .map_err(|e| failure("revision_conflict", &e.message))?;
        if self.directory_has_pending_write(id)? {
            return Err(failure(
                "revision_conflict",
                "Resolve the pending File write before recovery",
            ));
        }
        if !self.directory_has_frozen_head(&document)? {
            return Err(failure(
                "source_not_ready",
                "Latest File version has no independent verified snapshot",
            ));
        }
        let target = business_path(&root, &current.relative_path)?;
        let parent = target
            .parent()
            .ok_or_else(|| failure("invalid_path", "File has no parent directory"))?;
        let parent_metadata = fs::symlink_metadata(parent)?;
        if !parent_metadata.is_dir() || parent_metadata.file_type().is_symlink() {
            return Err(failure(
                "invalid_path",
                "Original parent directory is unavailable",
            ));
        }
        let parent_identity = directory_identity(parent)?;
        self.directory_unclaimed(&target, object)?;
        match fs::symlink_metadata(&target) {
            Ok(_) => {
                return Err(failure(
                    "revision_conflict",
                    "Original location is occupied; recovery never overwrites it",
                ))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        let stored: String = self.conn.query_row(
            "SELECT managed_path FROM document_versions WHERE document_id=?1 AND version_number=?2",
            params![id, expected_version_number],
            |r| r.get(0),
        )?;
        let snapshot = self.decode_path_ref(&stored);
        let history = Path::new(&document.history_dir_path);
        file_versions::relative(&self.workspace_root, history)?;
        file_versions::relative(history, &snapshot)?;
        let staged = parent.join(format!(".mind-recover-{}", file_versions::token()));
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)?;
        let staged_identity = file_versions::identity(&output)?;
        let result = (|| -> Result<DirectoryFile> {
            let input = crate::source_file_snapshot::open_regular(&snapshot)
                .map_err(|e| failure("source_not_ready", &e.message))?;
            let limit = crate::file_text_patch::MAX_FILE_BYTES as u64;
            let copied = std::io::copy(&mut input.take(limit + 1), &mut output)?;
            output.sync_all()?;
            if copied > limit {
                return Err(failure(
                    "budget_exceeded",
                    "Historical snapshot exceeds recovery budget",
                ));
            }
            if file_versions::path_identity(&staged)? != staged_identity
                || file_versions::checksum(&staged)? != expected_content_hash
            {
                return Err(failure(
                    "source_changed",
                    "Historical snapshot failed its registered content hash",
                ));
            }
            // Repeat the path and ownership boundary after copying external bytes.
            business_path(&root, &current.relative_path)?;
            self.directory_unclaimed(&target, object)?;
            self.directory_baseline(object, expected_version_number, expected_content_hash)?;
            if directory_identity(parent)? != parent_identity {
                return Err(failure(
                    "revision_conflict",
                    "Original parent directory changed during recovery",
                ));
            }
            let tx = self.conn.unchecked_transaction()?;
            file_versions::move_exclusive(&staged, &target)?;
            if file_versions::path_identity(&target)? != staged_identity
                || file_versions::checksum(&target)? != expected_content_hash
                || directory_identity(parent)? != parent_identity
            {
                return Err(failure(
                    "revision_conflict",
                    "Recovered File changed before registration",
                ));
            }
            file_versions::sync_directory(parent)?;
            tx.execute("UPDATE project_directory_files SET physical_identity=?2,state='ready',reason=NULL WHERE document_id=?1", params![id, serde_json::to_string(&staged_identity)?])?;
            tx.execute("UPDATE documents SET health='normal' WHERE id=?1", [id])?;
            self.directory_change(&tx, object, "file.directory.recover", expected_content_hash)?;
            tx.commit()?;
            self.directory_projection(object)
        })();
        // The stage is independent of history and is never published partially.
        match fs::symlink_metadata(&staged) {
            Ok(_) if file_versions::path_identity(&staged)? == staged_identity => {
                fs::remove_file(&staged)?;
                file_versions::sync_directory(parent)?;
            }
            Ok(_) => {
                return Err(failure(
                    "revision_conflict",
                    "Recovery stage was replaced; foreign object preserved",
                ))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        result
    }
}

#[cfg(test)]
#[path = "project_directory_files_recovery_tests.rs"]
mod tests;
