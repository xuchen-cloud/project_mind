//! External saves update one durable working copy. The immutable head remains
//! the CAS baseline for history, references and operations that can replace it.
use super::*;
use crate::db::file_working::{read_bounded, Durable, State};
use crate::source_file_snapshot::FileStamp;

impl Database {
    // Caller holds the project and file leases. Internal pending edits never
    // enter here: if disk diverges from them the user must resolve both copies.
    pub(super) fn observe_external_edit(
        &self,
        object: &ObjectRef,
        document: &crate::models::DocumentRecord,
        path: &Path,
        hash: String,
        archived: &str,
    ) -> Result<DirectoryFile> {
        let _identities = self.file_storage_lock("file-import-identities", 1, true)?;
        let _permit = self.file_commit_permit().map_err(|e| anyhow!(e.message))?;
        let _durable = Durable::new(&self.conn).map_err(|e| anyhow!(e.message))?;
        let id = document.id;
        let prior = self.working_state(id).map_err(|e| anyhow!(e.message))?;
        if prior.as_ref().is_some_and(|p| p.pending && !p.external) {
            return self.directory_state(object, "ambiguous", WORKING_CONFLICT);
        }
        let meta = fs::symlink_metadata(path)?;
        let stamp = FileStamp::from_metadata(&meta);
        let identity = file_versions::path_identity(path)?;
        self.directory_unclaimed(path, object)?;
        let bytes = read_bounded(path, &hash).map_err(|e| failure("source_changed", &e.message))?;
        // Use the real write time, including edits while the app was closed.
        // A replacement with identical bytes must not restart the quiet period.
        let now = chrono::Utc::now().timestamp_millis();
        let modified = chrono::DateTime::<chrono::Utc>::from(meta.modified()?)
            .timestamp_millis()
            .min(now);
        let activity = match &prior {
            Some(p) if p.pending && p.hash == hash => p.activity.unwrap_or(modified),
            Some(p) if p.pending && p.activity.is_some_and(|last| modified <= last) => now,
            _ => modified,
        };
        let pending = hash != archived;
        let state = State {
            revision: prior
                .as_ref()
                .map_or(document.current_version_number, |p| p.revision)
                .checked_add(1)
                .ok_or_else(|| failure("budget_exceeded", "文件修改次数超出上限。"))?,
            hash,
            identity,
            activity: pending.then_some(activity),
            pending,
            external: pending,
        };
        let tx = rusqlite::Transaction::new_unchecked(
            &self.conn,
            rusqlite::TransactionBehavior::Immediate,
        )?;
        let (_, root) = self.directory_target(object)?;
        business_path(
            &root,
            &file_versions::relative(&root, path)?.replace('\\', "/"),
        )?;
        self.directory_unclaimed(path, object)?;
        let updated = tx.execute(
            "UPDATE documents SET health='normal',updated_at=?1
             WHERE id=?2 AND current_version_number=?3 AND managed_path=?4 AND project_id IS ?5",
            params![
                super::super::now_iso(),
                id,
                document.current_version_number,
                self.encode_path_ref(path),
                document.project_id
            ],
        )?;
        if updated != 1 || tx.execute(
            "INSERT INTO file_working_contents(document_id,state,bytes) VALUES (?1,?2,?3)
             ON CONFLICT(document_id) DO UPDATE SET state=excluded.state,bytes=excluded.bytes
             WHERE file_working_contents.journal IS NULL",
            params![id,serde_json::to_string(&state)?,bytes],
        )? != 1 || tx.execute(
            "UPDATE project_directory_files SET physical_identity=?1,state='ready',reason=NULL WHERE document_id=?2",
            params![serde_json::to_string(&state.identity)?,id],
        )? != 1 {
            return Err(failure("revision_conflict", "文件状态已变化，请刷新后重试。"));
        }
        self.directory_change(&tx, object, "file.working.save", &state.hash)?;
        if FileStamp::from_metadata(&fs::symlink_metadata(path)?) != stamp
            || file_versions::path_identity(path)? != state.identity
        {
            return Err(failure("source_changed", "文件仍在修改，请稍后刷新。"));
        }
        tx.commit()?;
        self.directory_projection(object)
    }

    /// Version zero is reserved for the latest GUI preview. It cannot be used
    /// as a fixed reference by the model, historical export or source readers.
    pub(crate) fn project_file_preview_bytes(
        &self,
        input: &FileBytesInput,
    ) -> Result<FileBytesResult> {
        if input.version_number != 0 {
            return self.project_file_read_bytes(input);
        }
        use base64::{engine::general_purpose::STANDARD, Engine};
        let (project, id) = file_id(&input.object)?;
        let _project = self.file_project_lock(project, false)?;
        let _file = self.file_version_lock(id)?;
        let current = self.directory_projection(&input.object)?;
        if current.working_hash.as_deref() != Some(&input.expected_content_hash) {
            return Err(failure("source_changed", "当前内容已变化，请刷新。"));
        }
        let (_, root) = self.directory_target(&input.object)?;
        let path = business_path(&root, &current.relative_path)?;
        let length = fs::symlink_metadata(&path)?.len();
        if length > byte_limit(&current.name) as u64 {
            return Err(failure("budget_exceeded", "当前内容超过预览大小限制。"));
        }
        if self.file_working_pending_match(&input.object)? != Some(true) {
            return Err(failure("source_changed", "当前文件已变化，请刷新。"));
        }
        let bytes = read_bounded(&path, &input.expected_content_hash)
            .map_err(|e| failure("source_changed", &e.message))?;
        business_path(&root, &current.relative_path)?;
        if bytes.len() as u64 != length {
            return Err(failure("source_changed", "当前文件已变化，请刷新。"));
        }
        Ok(FileBytesResult {
            object: input.object.clone(),
            version_number: 0,
            content_hash: input.expected_content_hash.clone(),
            mime: mime_guess::from_path(&current.name)
                .first_or_octet_stream()
                .essence_str()
                .into(),
            name: current.name,
            byte_length: bytes.len(),
            base64: STANDARD.encode(bytes),
        })
    }
}
