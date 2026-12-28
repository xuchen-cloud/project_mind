//! Original-location restoration for directory Files. A durable intent protects
//! both the replaced live bytes and the staged historical bytes. Version rows
//! and the existing registered receipt commit together; recovery never changes
//! a historical path or removes a referenced snapshot.
use super::*;
use crate::{
    agent::{
        access::RequestContext,
        errors::{AgentError, AgentResult, ErrorCode},
        models::WorkspaceBinding,
    },
    db::file_versions::{CommittedVersion, FileVersionCommitOutcome, FileVersionUpdate},
    file_version_restore::{FileRestoreSource, FileVersionRestore},
    workspace_commit_fence::WorkspaceCommitFence,
};

#[cfg(test)]
#[derive(Clone, Copy)]
enum RestorePhase {
    JournalDurable = 1,
    OriginalArchived,
    HistoricalPlaced,
    Committed,
}

#[cfg(test)]
fn crash_point(phase: RestorePhase) {
    // Reuse the File fixture's ready/resume handshake so a parent can hold a
    // real SQLite read lease and SIGKILL a writer before COMMIT completes.
    if std::env::var("MIND_DIRECTORY_RESTORE_PAUSE_STAGE")
        .ok()
        .and_then(|stage| stage.parse::<u8>().ok())
        == Some(phase as u8)
    {
        let ready = std::env::var("MIND_DIRECTORY_RESTORE_READY").unwrap();
        let resume = std::env::var("MIND_DIRECTORY_RESTORE_RESUME").unwrap();
        fs::write(ready, b"ready").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        while !Path::new(&resume).exists() {
            if std::time::Instant::now() >= deadline {
                std::process::exit(92);
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    if std::env::var("MIND_DIRECTORY_RESTORE_CRASH_STAGE")
        .ok()
        .and_then(|stage| stage.parse::<u8>().ok())
        != Some(phase as u8)
    {
        return;
    }
    #[cfg(unix)]
    {
        // Match the existing File crash fixture: SIGKILL runs neither Rust
        // destructors nor application cleanup, leaving SQLite/FS recovery real.
        unsafe extern "C" {
            fn kill(pid: i32, signal: i32) -> i32;
        }
        let result = unsafe { kill(std::process::id() as i32, 9) };
        assert_eq!(result, 0, "Cannot kill crash fixture");
        // SIGKILL may be delivered on another thread; exit() must not win.
        loop { std::thread::park(); }
    }
    #[cfg(not(unix))]
    std::process::exit(91);
}


// Tests model two rename devices while exercising real files, journals and SQL.
#[cfg(test)]
thread_local! { static RESTORE_TEST_VOLUMES: std::cell::RefCell<Option<(PathBuf,PathBuf)>> = const { std::cell::RefCell::new(None) }; }
#[cfg(test)]
pub(in crate::db) struct RestoreTestVolumes;
#[cfg(test)]
impl Drop for RestoreTestVolumes {
    fn drop(&mut self) {
        RESTORE_TEST_VOLUMES.with(|v| *v.borrow_mut() = None);
    }
}
fn restore_move(from: &Path, to: &Path) -> Result<()> {
    #[cfg(test)]
    RESTORE_TEST_VOLUMES.with(|v| -> Result<()> {
        if let Some((history, live)) = &*v.borrow() {
            let device = |p: &Path| {
                if p.starts_with(history) {
                    1
                } else if p.starts_with(live) {
                    2
                } else {
                    0
                }
            };
            if device(from) != device(to) {
                return Err(
                    std::io::Error::from_raw_os_error(if cfg!(windows) { 17 } else { 18 }).into(),
                );
            }
        }
        Ok(())
    })?;
    file_versions::move_exclusive(from, to)
}

enum ReplacementSource<'a> {
    File(&'a Path),
    Patch(&'a [u8]),
}

/// The original-location journal covers restore and server-owned uploads.
/// Untagged DTOs preserve existing durable restore journals exactly.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum DirectoryReplaceInput {
    Drop {object:ObjectRef,intent: file_versions::GuiFileVersionIntent},
    Patch { update: FileVersionUpdate, patch_hash: String },
    Restore(FileVersionRestore),
    Staged(crate::file_content::FileContentUpdate),
}
impl DirectoryReplaceInput {
    fn object(&self)->&ObjectRef { match self { Self::Patch {update,..}=>&update.object, Self::Drop {object,..}=>object, Self::Restore(x)=>&x.object,Self::Staged(x)=>&x.object } }
    fn version(&self)->u32 { match self { Self::Patch {update,..}=>update.expected_version_number,Self::Drop {intent,..}=>intent.expected_version_number,Self::Restore(x)=>x.expected_version_number,Self::Staged(x)=>x.expected_version_number } }
    fn hash(&self)->&str { match self { Self::Patch {update,..}=>&update.expected_content_hash,Self::Drop {intent,..}=>&intent.expected_content_hash,Self::Restore(x)=>&x.expected_content_hash,Self::Staged(x)=>&x.expected_content_hash } }
    pub(super) fn restore(&self)->Option<&FileVersionRestore> { if let Self::Restore(x)=self {Some(x)} else {None} }
    pub(super) fn staged(&self)->Option<&crate::file_content::FileContentUpdate> { if let Self::Staged(x)=self {Some(x)} else {None} }
    pub(super) fn is_drop(&self)->bool { matches!(self,Self::Drop {..}) }
    pub(super) fn payload(&self,new_hash:&str)->file_versions::CommitPayload {
        if let Self::Drop {intent,..}=self {return file_versions::CommitPayload::NativeDrop {intent:intent.clone()};}
        let update=FileVersionUpdate {object:self.object().clone(),expected_version_number:self.version(),expected_content_hash:self.hash().into(),new_content_hash:new_hash.into()};
        file_versions::registered_payload(&update,if let Self::Patch {patch_hash,..}=self {Some(patch_hash.as_str())}else{None},self.staged().map(|x|x.staged_content_id.as_str()),self.restore())
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FrozenOriginal {
    path: String,
    identity: file_versions::FileIdentity,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RestoreJournal {
    // Missing on existing journals, whose staging/backup live in history.
    #[serde(default)]
    live_staging: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    frozen_original: Option<FrozenOriginal>,
    input: DirectoryReplaceInput,
    caller: String,
    request_id: String,
    target: String,
    staged: String,
    backup: String,
    original_identity: file_versions::FileIdentity,
    new_identity: file_versions::FileIdentity,
    new_hash: String,
}
fn error(error: anyhow::Error) -> AgentError {
    let error = FileServiceError::from_error(error);
    let code = match error.code {
        "revision_conflict" => ErrorCode::RevisionConflict,
        "ownership_mismatch" => ErrorCode::ScopeDenied,
        "source_changed" | "hash_mismatch" => ErrorCode::SourceChanged,
        "ambiguous_identity" => ErrorCode::FileChangedUnregistered,
        "budget_exceeded" => ErrorCode::BudgetExceeded,
        _ => ErrorCode::IoFailed,
    };
    AgentError::new(code, error.message)
}
impl Database {
    #[cfg(test)]
    pub(in crate::db) fn directory_restore_test_volumes(
        &self,
        history: &Path,
        live: &Path,
    ) -> RestoreTestVolumes {
        RESTORE_TEST_VOLUMES.with(|v| *v.borrow_mut() = Some((history.into(), live.into())));
        RestoreTestVolumes
    }
    fn directory_restore_schema(&self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS project_directory_restores (
            document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
            journal TEXT NOT NULL CHECK(json_valid(journal)));",
        )?;
        Ok(())
    }
    fn directory_restore_paths(
        &self,
        journal: &RestoreJournal,
    ) -> Result<(PathBuf, PathBuf, PathBuf)> {
        let (document, root) = self.directory_target(journal.input.object())?;
        let target = self.decode_path_ref(&journal.target);
        let staged = self.decode_path_ref(&journal.staged);
        let backup = self.decode_path_ref(&journal.backup);
        let history = Path::new(&document.history_dir_path);
        let staging_parent = if journal.live_staging {
            target.parent()
        } else {
            Some(history)
        };
        if target != Path::new(&document.managed_path)
            || staged.parent() != staging_parent
            || backup.parent() != staging_parent
            || staged == backup
        {
            return Err(failure(
                "ambiguous_identity",
                "Restore intent locations no longer belong to this File",
            ));
        }
        visible_path(
            &root,
            &file_versions::relative(&root, &target)?.replace('\\', "/"),
        )?;
        let prefixes = if journal.live_staging {
            (".pm-restore-new-", ".pm-restore-old-")
        } else {
            ("restore-new-", "restore-old-")
        };
        for (path, prefix) in [(&staged, prefixes.0), (&backup, prefixes.1)] {
            file_versions::relative(&self.workspace_root, path)?;
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            if !name.strip_prefix(prefix).is_some_and(|token| {
                token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
            }) {
                return Err(failure(
                    "ambiguous_identity",
                    "Invalid restore staging ownership",
                ));
            }
        }
        if let Some(frozen) = &journal.frozen_original {
            let snapshot = self.decode_path_ref(&frozen.path);
            file_versions::relative(&self.workspace_root, &snapshot)?;
            if snapshot.parent() != Some(history)
                || frozen.identity == journal.original_identity
                || !snapshot
                    .file_name()
                    .and_then(|name| name.to_str())
                    .and_then(|name| name.strip_prefix("restore-history-"))
                    .is_some_and(|token| {
                        token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
                    })
            {
                return Err(failure(
                    "ambiguous_identity",
                    "Invalid frozen original snapshot ownership",
                ));
            }
        }
        Ok((target, staged, backup))
    }
    fn directory_restore_remove_owned(
        &self,
        path: &Path,
        identity: &file_versions::FileIdentity,
        hash: &str,
    ) -> Result<()> {
        match fs::symlink_metadata(path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
            Ok(_) => (),
        }
        if file_versions::path_identity(path)? != *identity
            || file_versions::checksum(path)? != hash
        {
            return Err(failure(
                "ambiguous_identity",
                "Restore staging contains foreign or changed bytes; intent retained",
            ));
        }
        let referenced:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM document_versions WHERE managed_path=?1)",[self.encode_path_ref(path)],|r|r.get(0))?;
        if !referenced { fs::remove_file(path)?; file_versions::sync_directory(path.parent().unwrap())?; }
        Ok(())
    }
    pub(in crate::db) fn directory_restore_recover_locked(&self, object: &ObjectRef) -> Result<()> {
        self.directory_restore_schema()?;
        let (_, id) = file_id(object)?;
        let pending: Option<String> = self
            .conn
            .query_row(
                "SELECT journal FROM project_directory_restores WHERE document_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(pending) = pending else {
            return Ok(());
        };
        let journal: RestoreJournal = serde_json::from_str(&pending)?;
        if journal.input.object() != object {
            return Err(failure(
                "ownership_mismatch",
                "Restore intent belongs to another File",
            ));
        }
        let (target, staged, backup) = self.directory_restore_paths(&journal)?;
        let payload = journal.input.payload(&journal.new_hash);
        let receipt: Option<CommittedVersion> = self
            .agent_operation_replay(
                &journal.caller,
                &journal.request_id,
                "file.version.commit",
                &payload,
            )
            .map_err(|e| anyhow!(e.message))?;
        if receipt.is_none() {
            self.directory_baseline(
                object,
                journal.input.version(),
                journal.input.hash(),
            )?;
            // Roll back only our own replacement. A foreign file at the live
            // location stays untouched and requires explicit reconciliation.
            match file_versions::path_identity(&target) {
                Ok(identity) if identity == journal.new_identity => {
                    if file_versions::checksum(&target)? != journal.new_hash {
                        return Err(failure(
                            "ambiguous_identity",
                            "Restored live bytes changed before commit; intent retained",
                        ));
                    }
                    restore_move(&target, &staged)?;
                }
                Ok(identity) if identity == journal.original_identity => {
                    if backup.exists()
                        || file_versions::checksum(&target)? != journal.input.hash()
                    {
                        return Err(failure(
                            "ambiguous_identity",
                            "Original live bytes changed during interrupted restore",
                        ));
                    }
                }
                Ok(_) => {
                    return Err(failure(
                        "ambiguous_identity",
                        "Foreign live bytes occupy the restore target",
                    ))
                }
                Err(error)
                    if fs::symlink_metadata(&target)
                        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
                {
                    let _ = error;
                }
                Err(error) => return Err(error),
            }
            if !target.exists() {
                if file_versions::path_identity(&backup)? != journal.original_identity
                    || file_versions::checksum(&backup)? != journal.input.hash()
                {
                    return Err(failure(
                        "ambiguous_identity",
                        "Original restore backup changed",
                    ));
                }
                restore_move(&backup, &target)?;
                file_versions::sync_directory(target.parent().unwrap())?;
                file_versions::sync_directory(backup.parent().unwrap())?;
            }
        }
        self.directory_restore_remove_owned(
            &backup,
            &journal.original_identity,
            journal.input.hash(),
        )?;
        self.directory_restore_remove_owned(&staged, &journal.new_identity, &journal.new_hash)?;
        if let Some(frozen) = &journal.frozen_original {
            self.directory_restore_remove_owned(&self.decode_path_ref(&frozen.path), &frozen.identity, journal.input.hash())?;
        }
        self.conn.execute(
            "DELETE FROM project_directory_restores WHERE document_id=?1",
            [id],
        )?;
        Ok(())
    }
    pub(super) fn directory_restore_recover(&self, object: &ObjectRef) -> Result<()> {
        let (project, id) = file_id(object)?;
        let _project = self.file_project_lock(project, false)?;
        let _file = self.file_version_lock(id)?;
        self.directory_restore_recover_locked(object)
    }
    pub(in crate::db) fn project_file_drop_bound(&self,request:&RequestContext,binding:&WorkspaceBinding,intent:&file_versions::GuiFileVersionIntent,fence:&WorkspaceCommitFence)->AgentResult<FileVersionCommitOutcome> {
        self.file_flow_gui(request,binding)?;
        self.file_version_recover_pending().map_err(error)?;
        let object=ObjectRef {workspace_id:binding.workspace_id.clone(),scope:super::super::file_scope::scope(intent.project_id),kind:ObjectKind::File,id:intent.document_id.to_string()};
        let source=Path::new(intent.source_path.as_deref().ok_or_else(||AgentError::new(ErrorCode::InvalidArgument,"Drop source snapshot missing"))?);
        let input=DirectoryReplaceInput::Drop {object,intent:intent.clone()};
        let precommit=|| -> AgentResult<()> {
            let metadata=self.file_version_gui_metadata(&file_versions::GuiFileVersionPrepare {document_id:intent.document_id,project_id:intent.project_id,managed_path:intent.managed_path.clone(),expected_version_number:intent.expected_version_number,source_path:None})?;
            if metadata.registered_content_hash != intent.registered_content_hash || intent.registered_content_hash.as_ref()!=Some(&intent.expected_content_hash) {
                return Err(AgentError::new(ErrorCode::RevisionConflict,"Drop registered baseline changed"));
            }
            if file_versions::checksum(source).map_err(error)? != intent.new_content_hash {
                return Err(AgentError::new(ErrorCode::SourceChanged,"Drop snapshot changed"));
            }
            Ok(())
        };
        let synchronous:i64=self.conn.pragma_query_value(None,"synchronous",|r|r.get(0)).map_err(|e|error(e.into()))?;
        self.conn.pragma_update(None,"synchronous",synchronous.max(2)).map_err(|e|error(e.into()))?;
        let result=self.directory_replace_bound(request,binding,&input,ReplacementSource::File(source),&intent.new_content_hash,None,fence,&precommit);
        self.conn.pragma_update(None,"synchronous",synchronous).map_err(|e|error(e.into()))?;
        result
    }
    /// The rollback inode may have external hardlinks. Only an independently
    /// copied and verified snapshot may become the immutable first version.
    pub(super) fn directory_drop_finalize(
        &self,
        tx: &rusqlite::Transaction<'_>,
        id: i64,
        live: &str,
    ) -> Result<()> {
        let json: String = tx.query_row(
            "SELECT journal FROM project_directory_restores WHERE document_id=?1",
            [id],
            |r| r.get(0),
        )?;
        let journal: RestoreJournal = serde_json::from_str(&json)?;
        let (_, _, backup) = self.directory_restore_paths(&journal)?;
        if file_versions::path_identity(&backup)? != journal.original_identity
            || file_versions::checksum(&backup)? != journal.input.hash()
        {
            return Err(failure("source_changed", "Drop original backup changed"));
        }
        let aliases_live:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM document_versions WHERE document_id=?1 AND managed_path=?2)",params![id,live],|r|r.get(0))?;
        if aliases_live {
            let frozen = journal
                .frozen_original
                .as_ref()
                .ok_or_else(|| failure("source_changed", "Drop original snapshot missing"))?;
            let snapshot = self.decode_path_ref(&frozen.path);
            if file_versions::path_identity(&snapshot)? != frozen.identity
                || file_versions::checksum(&snapshot)? != journal.input.hash()
            {
                return Err(failure("source_changed", "Drop original snapshot changed"));
            }
            tx.execute("UPDATE document_versions SET managed_path=?1 WHERE document_id=?2 AND managed_path=?3",params![frozen.path,id,live])?;
        }
        tx.execute(
            "DELETE FROM file_working_sessions WHERE document_id=?1",
            [id],
        )?;
        tx.execute(
            "DELETE FROM file_working_contents WHERE document_id=?1",
            [id],
        )?;
        Ok(())
    }
    pub(crate) fn project_file_restore_bound(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        input: &FileVersionRestore,
        source: &FileRestoreSource,
        fence: &WorkspaceCommitFence,
        precommit: &dyn Fn() -> AgentResult<()>,
    ) -> AgentResult<FileVersionCommitOutcome> {
        input.validate()?;
        self.directory_replace_bound(request,binding,&DirectoryReplaceInput::Restore(input.clone()),ReplacementSource::File(&source.managed_path),&source.content_hash,Some(source),fence,precommit)
    }
    pub(crate) fn project_file_staged_directory_bound(
        &self,request:&RequestContext,binding:&WorkspaceBinding,update:&FileVersionUpdate,stage_id:&str,source:&Path,
        fence:&WorkspaceCommitFence,precommit:&dyn Fn()->AgentResult<()>,
    )->AgentResult<FileVersionCommitOutcome> {
        let input=DirectoryReplaceInput::Staged(crate::file_content::FileContentUpdate {object:update.object.clone(),expected_version_number:update.expected_version_number,expected_content_hash:update.expected_content_hash.clone(),staged_content_id:stage_id.into()});
        self.directory_replace_bound(request,binding,&input,ReplacementSource::File(source),&update.new_content_hash,None,fence,precommit)
    }
    pub(crate) fn project_file_patch_directory_bound(
        &self, request:&RequestContext, binding:&WorkspaceBinding, update:&FileVersionUpdate, patch_hash:&str, bytes:&[u8], fence:&WorkspaceCommitFence,
    )->AgentResult<FileVersionCommitOutcome> {
        let input = DirectoryReplaceInput::Patch {update:update.clone(),patch_hash:patch_hash.into()};
        self.directory_replace_bound(request,binding,&input,ReplacementSource::Patch(bytes),&update.new_content_hash,None,fence,&|| Ok(()))
    }
    fn directory_replace_authorize(
        &self,request:&RequestContext,binding:&WorkspaceBinding,input:&DirectoryReplaceInput,historical:Option<&FileRestoreSource>,
    )->AgentResult<()> {
        if let Some(restore)=input.restore() {
            if &self.file_version_restore_source(request,binding,restore)?!=historical.unwrap() {return Err(AgentError::new(ErrorCode::RevisionConflict,"Historical source changed during replacement"));}
        } else { self.file_version_registered_target(request,binding,input.object())?; }
        Ok(())
    }
    fn directory_replace_bound(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        input: &DirectoryReplaceInput,
        source: ReplacementSource<'_>,
        new_hash: &str,
        historical: Option<&FileRestoreSource>,
        fence: &WorkspaceCommitFence,
        precommit: &dyn Fn() -> AgentResult<()>,
    ) -> AgentResult<FileVersionCommitOutcome> {
        let (project, id) = file_id(input.object()).map_err(error)?;
        let _project = self.file_project_lock(project, false).map_err(error)?;
        let _file = self.file_version_lock(id).map_err(error)?;
        self.directory_restore_recover_locked(input.object())
            .map_err(error)?;
        self.working_recover_locked(input.object())?;
        self.directory_replace_authorize(request, binding, input, historical)?;
        let payload = input.payload(new_hash);
        if let Some(receipt) = self.agent_operation_replay(
            &request.caller.key(),
            &request.request_id,
            "file.version.commit",
            &payload,
        )? {
            return Ok(FileVersionCommitOutcome {
                receipt,
                committed: false,
            });
        }
        self.file_working_require_archived(id)?;
        let current = self
            .directory_baseline(input.object(), input.version(), input.hash())
            .map_err(error)?;
        require_document(&current.name).map_err(error)?;
        let target = PathBuf::from(&current.managed_path);
        let physical: file_versions::FileIdentity = serde_json::from_str(
            &self
                .conn
                .query_row(
                    "SELECT physical_identity FROM project_directory_files WHERE document_id=?1",
                    [id],
                    |r| r.get::<_, String>(0),
                )
                .map_err(|e| AgentError::new(ErrorCode::IoFailed, e.to_string()))?,
        )
        .map_err(|e| AgentError::new(ErrorCode::IoFailed, e.to_string()))?;
        if file_versions::path_identity(&target).map_err(error)? != physical
            || file_versions::checksum(&target).map_err(error)? != input.hash()
        {
            return Err(AgentError::new(
                ErrorCode::FileChangedUnregistered,
                "Register or confirm current live bytes before restoration",
            ));
        }
        if new_hash == input.hash() {
            precommit()?;
            let _permit = fence.enter()?;
            let receipt = CommittedVersion {
                document_id: id,
                version_number: current.current_version_number,
                content_hash: new_hash.to_owned(),
                no_change: true,
            };
            let receipt = self.agent_atomic_operation(
                &request.caller.key(),
                &request.request_id,
                "file.version.commit",
                &payload,
                |_| {
                    if input.is_drop() || matches!(input, DirectoryReplaceInput::Patch {..}) {
                        self.directory_replace_authorize(request, binding, input, historical)?;
                        self.directory_baseline(input.object(), input.version(), input.hash())
                            .map_err(error)?;
                        if file_versions::path_identity(&target).map_err(error)? != physical
                            || file_versions::checksum(&target).map_err(error)? != input.hash()
                        {
                            return Err(AgentError::new(
                                ErrorCode::RevisionConflict,
                                "Drop target changed before noChange receipt",
                            ));
                        }
                        precommit()?;
                    }
                    Ok((receipt, None))
                },
            )?;
            return Ok(FileVersionCommitOutcome {
                receipt,
                committed: true,
            });
        }
        let history = Path::new(&current.history_dir_path);
        file_versions::create_owned_directories(&self.workspace_root, history).map_err(error)?;
        let nonce = file_versions::token();
        // The owner may have moved to a different volume while immutable
        // history remains at its original path. Every rename stays on live's
        // volume; history is populated only by verified copies.
        let live_parent = target
            .parent()
            .ok_or_else(|| AgentError::new(ErrorCode::InvalidArgument, "File has no parent"))?;
        let staged = live_parent.join(format!(".pm-restore-new-{nonce}"));
        let backup = live_parent.join(format!(".pm-restore-old-{nonce}"));
        let (hash, new_identity) = match source {
            ReplacementSource::Patch(bytes) => {
                use std::io::Write;
                let mut file = fs::OpenOptions::new().write(true).create_new(true)
                    .open(&staged).map_err(|e| error(e.into()))?;
                let identity = file_versions::identity(&file).map_err(error)?;
                if let Err(failure) = file.write_all(bytes).and_then(|_| file.sync_all()) {
                    drop(file);
                    if file_versions::path_identity(&staged).map_err(error)? == identity {
                        fs::remove_file(&staged).map_err(|cleanup| AgentError::new(
                            ErrorCode::IoFailed, format!("Patch staging failed: {failure}; cleanup failed: {cleanup}"),
                        ))?;
                    }
                    return Err(error(failure.into()));
                }
                drop(file);
                (file_versions::checksum(&staged).map_err(error)?, identity)
            }
            ReplacementSource::File(path) => {
                let (hash, _, identity) = file_versions::snapshot_bounded(
                    path, &staged, Some(crate::file_text_patch::MAX_FILE_BYTES as u64),
                ).map_err(error)?;
                (hash, identity)
            }
        };
        if hash != new_hash {
            return Err(AgentError::new(
                ErrorCode::SourceChanged,
                "Historical snapshot no longer matches its registered hash",
            ));
        }
        file_versions::sync_directory(live_parent).map_err(error)?;
        let aliases_live:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM document_versions WHERE document_id=?1 AND managed_path=?2)",params![id,self.encode_path_ref(&target)],|r|r.get(0)).map_err(|e|error(e.into()))?;
        let frozen_original = if input.is_drop() && aliases_live {
            let snapshot = history.join(format!("restore-history-{nonce}"));
            let (hash, original_identity, identity) = file_versions::snapshot_bounded(
                &target,
                &snapshot,
                Some(crate::file_text_patch::MAX_FILE_BYTES as u64),
            )
            .map_err(error)?;
            if original_identity != physical
                || identity == physical
                || hash != input.hash()
                || file_versions::checksum(&snapshot).map_err(error)? != input.hash()
            {
                return Err(AgentError::new(
                    ErrorCode::SourceChanged,
                    "File changed while freezing original version",
                ));
            }
            file_versions::sync_directory(history).map_err(error)?;
            Some(FrozenOriginal {
                path: self.encode_path_ref(&snapshot),
                identity,
            })
        } else {
            None
        };
        precommit()?;
        let journal = RestoreJournal {
            live_staging: true,
            frozen_original,
            input: input.clone(),
            caller: request.caller.key(),
            request_id: request.request_id.clone(),
            target: self.encode_path_ref(&target),
            staged: self.encode_path_ref(&staged),
            backup: self.encode_path_ref(&backup),
            original_identity: physical.clone(),
            new_identity,
            new_hash: hash.clone(),
        };
        self.conn
            .execute(
                "INSERT INTO project_directory_restores(document_id,journal) VALUES (?1,?2)",
                params![
                    id,
                    serde_json::to_string(&journal)
                        .map_err(|e| AgentError::new(ErrorCode::IoFailed, e.to_string()))?
                ],
            )
            .map_err(|e| AgentError::new(ErrorCode::IoFailed, e.to_string()))?;
        #[cfg(test)]
        crash_point(RestorePhase::JournalDurable);
        let result = (|| -> AgentResult<FileVersionCommitOutcome> {
            let _permit = fence.enter()?;
            self.directory_replace_authorize(request, binding, input, historical)?;
            self.directory_baseline(input.object(), input.version(), input.hash())
                .map_err(error)?;
            if file_versions::path_identity(&target).map_err(error)? != physical
                || file_versions::checksum(&target).map_err(error)? != input.hash()
            {
                return Err(AgentError::new(
                    ErrorCode::FileChangedUnregistered,
                    "Current live File changed before restoration",
                ));
            }
            restore_move(&target, &backup).map_err(error)?;
            file_versions::sync_directory(live_parent).map_err(error)?;
            #[cfg(test)]
            crash_point(RestorePhase::OriginalArchived);
            if file_versions::path_identity(&backup).map_err(error)? != physical
                || file_versions::checksum(&backup).map_err(error)? != input.hash()
            {
                return Err(AgentError::new(
                    ErrorCode::FileChangedUnregistered,
                    "Current File changed during replacement",
                ));
            }
            restore_move(&staged, &target).map_err(error)?;
            file_versions::sync_directory(live_parent).map_err(error)?;
            #[cfg(test)]
            crash_point(RestorePhase::HistoricalPlaced);
            precommit()?;
            let published = self
                .directory_publish_locked(
                    &binding.workspace_id,
                    project,
                    &target,
                    input.object(),
                    DirectoryPublish::Replace,
                    Some((input.version(), input.hash())),
                    Some((request, input)),
                    None,
                )
                .map_err(error)?;
            if published.state != "ready" {
                return Err(AgentError::new(
                    ErrorCode::SourceNotReady,
                    "Restored bytes did not form a registered version",
                ));
            }
            #[cfg(test)]
            crash_point(RestorePhase::Committed);
            let receipt = self
                .agent_operation_replay(
                    &request.caller.key(),
                    &request.request_id,
                    "file.version.commit",
                    &payload,
                )?
                .ok_or_else(|| {
                    AgentError::new(
                        ErrorCode::IoFailed,
                        "Restoration receipt missing after commit",
                    )
                })?;
            Ok(FileVersionCommitOutcome {
                receipt,
                committed: true,
            })
        })();
        match self.directory_restore_recover_locked(input.object()) {
            Ok(()) => result,
            Err(recovery) => Err(AgentError::new(
                ErrorCode::IoFailed,
                format!("Restore recovery requires attention: {recovery:#}"),
            )),
        }
    }

}
