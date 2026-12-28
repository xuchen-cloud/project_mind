use super::*;
use crate::db::file_drop_plan::{checked_parent, source_stamp};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReviewedFileMove {
    pub object: ObjectRef,
    pub generation: String,
    pub source_relative: String,
    pub target_relative: String,
    pub source_stamp: String,
    pub source_parent_identity: String,
    pub target_parent_identity: String,
    pub expected_version_number: u32,
    pub expected_content_hash: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveredInternalMove {
    request_id: String,
    source_path: String,
    destination: String,
    version_number: u32,
    error: Option<String>,
    pending: bool,
}
fn parent(relative: &str) -> &str {
    relative.rsplit_once('/').map_or("", |(parent, _)| parent)
}
impl Database {
    pub(super) fn reviewed_move_schema(&self) -> Result<()> {
        self.conn.execute_batch("CREATE TABLE IF NOT EXISTS reviewed_file_moves(request_id TEXT PRIMARY KEY,document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,payload TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','committed','cancelled')),result TEXT); CREATE UNIQUE INDEX IF NOT EXISTS idx_reviewed_pending_file ON reviewed_file_moves(document_id) WHERE state='pending';")?;
        Ok(())
    }
    pub(crate) fn recover_reviewed_moves(
        &self,
        owner: Option<i64>,
        generation: &str,
    ) -> Result<Vec<RecoveredInternalMove>> {
        self.reviewed_move_schema()?;
        let rows = self.conn.prepare(
            "SELECT m.request_id,m.payload FROM reviewed_file_moves m JOIN documents d ON d.id=m.document_id
             WHERE m.state='pending' AND d.project_id IS ?1"
        )?.query_map([owner],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?
          .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut reports = vec![];
        for (request_id, payload) in rows {
            let input: ReviewedFileMove = serde_json::from_str(&payload)?;
            if input.generation == generation || file_id(&input.object)?.0 != owner {
                continue;
            }
            let (_, id) = file_id(&input.object)?;
            let _project = self.file_project_lock(owner, false)?;
            let _file = self.file_version_lock(id)?;
            let waiting:bool=self.conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM reviewed_file_moves WHERE request_id=?1 AND document_id=?2 AND state='pending')",
                params![request_id,id],|r|r.get(0))?;
            if !waiting {
                continue;
            }
            let result = self.reviewed_recover_move_for(&input.object, Some(generation));
            let error = result.err().map(FileServiceError::from_error);
            reports.push(RecoveredInternalMove {
                request_id,
                source_path: input.source_relative,
                destination: input.target_relative,
                version_number: input.expected_version_number,
                pending: error.as_ref().is_some_and(|e| e.code == "move_pending"),
                error: error.map(|e| e.message),
            });
        }
        Ok(reports)
    }
    pub(super) fn reviewed_finish_move(
        &self,
        tx: &rusqlite::Transaction<'_>,
        object: &ObjectRef,
    ) -> Result<()> {
        let pending:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM reviewed_file_moves WHERE document_id=?1 AND state='pending')",[&object.id],|r|r.get(0))?;
        if !pending {
            return Ok(());
        }
        let result = serde_json::to_string(&self.directory_projection(object)?)?;
        tx.execute("UPDATE reviewed_file_moves SET state='committed',result=?2 WHERE document_id=?1 AND state='pending'",params![object.id,result])?;
        Ok(())
    }
    fn reviewed_cancel_move(&self, object: &ObjectRef, ambiguous: bool) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM project_directory_moves WHERE document_id=?1",
            [&object.id],
        )?;
        tx.execute("UPDATE reviewed_file_moves SET state='cancelled' WHERE document_id=?1 AND state='pending'",[&object.id])?;
        tx.commit()?;
        if ambiguous {
            self.directory_state(
                object,
                "ambiguous",
                "移动期间文件或父目录变化，请重新核对位置。",
            )?;
        }
        Ok(())
    }
    fn reviewed_paths(&self, input: &ReviewedFileMove) -> Result<(PathBuf, PathBuf)> {
        let (owner, _) = file_id(&input.object)?;
        let (_, root) = self.directory_target(&input.object)?;
        let source = visible_path(&root, &input.source_relative)?;
        let target = visible_path(&root, &input.target_relative)?;
        if input.source_parent_identity.is_empty() || input.target_parent_identity.is_empty() {
            return Err(failure("invalid_path", "移动目录必须已存在，请重新预检。"));
        }
        checked_parent(
            self,
            owner,
            parent(&input.source_relative),
            &input.source_parent_identity,
        )?;
        checked_parent(
            self,
            owner,
            parent(&input.target_relative),
            &input.target_parent_identity,
        )?;
        Ok((source, target))
    }
    pub(super) fn reviewed_recover_move_locked(&self, object: &ObjectRef) -> Result<bool> {
        self.reviewed_recover_move_for(object, None)
    }
    fn reviewed_recover_move_for(
        &self,
        object: &ObjectRef,
        generation: Option<&str>,
    ) -> Result<bool> {
        let result = self.reviewed_recover_move_inner(object, generation);
        if let Err(error) = result {
            let pending:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM reviewed_file_moves WHERE document_id=?1 AND state='pending')",[&object.id],|r|r.get(0))?;
            if pending {
                return Err(failure(
                    "move_pending",
                    &format!("移动结果尚未确认，请用原请求重试：{error}"),
                ));
            }
            return Err(error);
        }
        result
    }
    fn reviewed_recover_move_inner(
        &self,
        object: &ObjectRef,
        generation: Option<&str>,
    ) -> Result<bool> {
        let payload: Option<String> = self
            .conn
            .query_row(
                "SELECT payload FROM reviewed_file_moves WHERE document_id=?1 AND state='pending'",
                [&object.id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(payload) = payload else {
            return Ok(false);
        };
        let input: ReviewedFileMove = serde_json::from_str(&payload)?;
        let _identity = self.file_storage_lock("file-import-identities", 1, true)?;
        let _permit = self
            .file_commit_permit()
            .map_err(|e| failure("ownership_mismatch", &e.message))?;
        let paths = self.reviewed_paths(&input);
        let (source, target) = match paths {
            Ok(paths) => paths,
            Err(error) => {
                self.reviewed_cancel_move(object, true)?;
                return Err(error);
            }
        };
        let journal:Option<(String,String,u32,String,String)> = self.conn.query_row("SELECT original_path,target_path,version_number,content_hash,physical_identity FROM project_directory_moves WHERE document_id=?1",[&object.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional()?;
        let Some((old, next, version, hash, physical)) = journal else {
            self.reviewed_cancel_move(object, true)?;
            return Err(failure("revision_conflict", "移动记录不完整，请重新核对。"));
        };
        if self.decode_path_ref(&old) != source
            || self.decode_path_ref(&next) != target
            || version != input.expected_version_number
            || hash != input.expected_content_hash
        {
            self.reviewed_cancel_move(object, true)?;
            return Err(failure("revision_conflict", "移动记录不符，请重新核对。"));
        }
        if let Err(error) = self.directory_baseline(object, version, &hash) {
            self.reviewed_cancel_move(object, true)?;
            return Err(error);
        }
        if let Err(error) = self.file_working_require_archived(object.id.parse()?) {
            self.reviewed_cancel_move(object, false)?;
            return Err(failure("revision_conflict", &error.message));
        }
        let editing:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM file_working_sessions WHERE document_id=?1 AND generation=?2)",params![object.id,generation.unwrap_or(&input.generation)],|r|r.get(0))?;
        if editing {
            self.reviewed_cancel_move(object, false)?;
            return Err(failure(
                "revision_conflict",
                "请先保存并关闭该文件的编辑器，再移动文件。",
            ));
        }
        let exists = |path: &Path| -> Result<bool> {
            match fs::symlink_metadata(path) {
                Ok(_) => Ok(true),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
                Err(error) => Err(error.into()),
            }
        };
        let source_exists = exists(&source)?;
        let target_exists = exists(&target)?;
        if source_exists {
            if source_stamp(&source).ok().as_deref() != Some(&input.source_stamp)
                || file_versions::checksum(&source).ok().as_deref() != Some(&hash)
            {
                self.reviewed_cancel_move(object, true)?;
                return Err(failure("revision_conflict", "源文件已变化，请重新预检。"));
            }
            if target_exists {
                self.reviewed_cancel_move(object, false)?;
                return Err(failure("target_exists", "目标已被占用，未移动原文件。"));
            }
            if let Err(error) = self.directory_unclaimed(&target, object) {
                self.reviewed_cancel_move(object, false)?;
                return Err(error);
            }
            if let Err(error) = self.reviewed_paths(&input) {
                self.reviewed_cancel_move(object, true)?;
                return Err(error);
            }
            if source_stamp(&source)? != input.source_stamp {
                self.reviewed_cancel_move(object, true)?;
                return Err(failure(
                    "revision_conflict",
                    "源文件在移动前变化，请重新预检。",
                ));
            }
            if let Err(error) = directory_move_exclusive(&source, &target) {
                if source_stamp(&source).ok().as_deref() == Some(&input.source_stamp) {
                    self.reviewed_cancel_move(object, false)?;
                }
                return Err(error);
            }
        } else if !target_exists
            || source_stamp(&target).ok().as_deref() != Some(&input.source_stamp)
        {
            self.reviewed_cancel_move(object, true)?;
            return Err(failure(
                "revision_conflict",
                "中断的移动位置已变化，请重新核对。",
            ));
        }
        // Both parents must still be the reviewed directories after filesystem I/O.
        if let Err(error) = self.reviewed_paths(&input) {
            self.reviewed_cancel_move(object, true)?;
            return Err(error);
        }
        file_versions::sync_directory(source.parent().unwrap())?;
        file_versions::sync_directory(target.parent().unwrap())?;
        if let Err(error) =
            self.directory_finish_move(object, &source, &target, &physical, version, &hash)
        {
            if error
                .downcast_ref::<FileServiceError>()
                .is_some_and(|e| e.code == "ambiguous_identity")
            {
                self.reviewed_cancel_move(object, true)?;
            }
            return Err(error);
        }
        Ok(true)
    }
    pub(crate) fn project_file_move_reviewed(
        &self,
        input: &ReviewedFileMove,
        request_id: &str,
    ) -> Result<DirectoryFile> {
        match self.project_file_move_reviewed_inner(input, request_id) {
            Ok(result) => Ok(result),
            Err(error) => {
                let state = self
                    .conn
                    .query_row(
                        "SELECT payload,state FROM reviewed_file_moves WHERE request_id=?1",
                        [request_id],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                    )
                    .optional();
                match state {
                    Ok(Some((payload, state)))
                        if payload == serde_json::to_string(input)?
                            && (state == "pending" || state == "committed") =>
                    {
                        Err(failure(
                            "move_pending",
                            &format!("移动结果尚未确认，请使用原请求重试：{error}"),
                        ))
                    }
                    Err(_) => Err(failure(
                        "move_pending",
                        &format!("无法读取移动回执，请使用原请求重试：{error}"),
                    )),
                    _ => Err(error),
                }
            }
        }
    }
    fn project_file_move_reviewed_inner(
        &self,
        input: &ReviewedFileMove,
        request_id: &str,
    ) -> Result<DirectoryFile> {
        if request_id.is_empty() || request_id.len() > 128 || input.generation.is_empty() {
            return Err(failure("invalid_argument", "移动请求标识无效。"));
        }
        self.directory_schema()?;
        let (owner, id) = file_id(&input.object)?;
        let _project = self.file_project_lock(owner, false)?;
        let _file = self.file_version_lock(id)?;
        self.directory_target(&input.object)?;
        let payload = serde_json::to_string(input)?;
        let replay = self
            .conn
            .query_row(
                "SELECT payload,state,result FROM reviewed_file_moves WHERE request_id=?1",
                [request_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        if let Some((prior, state, result)) = replay {
            if prior != payload {
                return Err(failure("revision_conflict", "请求标识已用于其他移动。"));
            }
            if state == "committed" {
                return Ok(serde_json::from_str(
                    &result.ok_or_else(|| failure("revision_conflict", "移动回执缺失。"))?,
                )?);
            }
            if state == "cancelled" {
                return Err(failure(
                    "revision_conflict",
                    "此次移动已取消，请重新预检后重试。",
                ));
            }
            self.reviewed_recover_move_locked(&input.object)?;
            let result: String = self.conn.query_row(
                "SELECT result FROM reviewed_file_moves WHERE request_id=?1 AND state='committed'",
                [request_id],
                |r| r.get(0),
            )?;
            return Ok(serde_json::from_str(&result)?);
        }
        if self.directory_has_pending_write(id)? {
            return Err(failure(
                "revision_conflict",
                "文件还有待处理操作，请先核对。",
            ));
        }
        let _identity = self.file_storage_lock("file-import-identities", 1, true)?;
        let _permit = self
            .file_commit_permit()
            .map_err(|e| failure("ownership_mismatch", &e.message))?;
        let document = self.directory_baseline(
            &input.object,
            input.expected_version_number,
            &input.expected_content_hash,
        )?;
        if self.directory_projection(&input.object)?.state != "ready" {
            return Err(failure("source_not_ready", "请先核对文件并登记当前版本。"));
        }
        self.file_working_require_archived(id)
            .map_err(|e| failure("revision_conflict", &e.message))?;
        let editing:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM file_working_sessions WHERE document_id=?1 AND generation=?2)",params![id,input.generation],|r|r.get(0))?;
        if editing {
            return Err(failure(
                "revision_conflict",
                "请先保存并关闭该文件的编辑器，再移动文件。",
            ));
        }
        require_document(&input.source_relative)?;
        require_document(&input.target_relative)?;
        let (source, target) = self.reviewed_paths(input)?;
        if source == target || Path::new(&document.managed_path) != source {
            return Err(failure("revision_conflict", "文件位置已变化，请重新预检。"));
        }
        self.file_owner_require_unshared_root(&source, owner)?;
        self.record_owner_require_unshared_root(&source, owner)?;
        self.directory_require_no_pending(&target, owner)?;
        self.directory_unclaimed(&target, &input.object)?;
        if fs::symlink_metadata(&target).is_ok() {
            return Err(failure("target_exists", "目标已存在，不能覆盖。"));
        }
        if source_stamp(&source)? != input.source_stamp
            || file_versions::checksum(&source)? != input.expected_content_hash
        {
            return Err(failure("revision_conflict", "源文件已变化，请重新预检。"));
        }
        let physical: String = self.conn.query_row(
            "SELECT physical_identity FROM project_directory_files WHERE document_id=?1",
            [id],
            |r| r.get(0),
        )?;
        if serde_json::to_string(&file_versions::path_identity(&source)?)? != physical {
            return Err(failure(
                "revision_conflict",
                "源文件身份已变化，请重新核对。",
            ));
        }
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("INSERT INTO project_directory_moves(document_id,original_path,target_path,physical_identity,content_hash,version_number) VALUES (?1,?2,?3,?4,?5,?6)",params![id,self.encode_path_ref(&source),self.encode_path_ref(&target),physical,input.expected_content_hash,input.expected_version_number])?;
        tx.execute("INSERT INTO reviewed_file_moves(request_id,document_id,payload,state) VALUES (?1,?2,?3,'pending')",params![request_id,id,payload])?;
        tx.commit()?;
        // Release the identity lease/permit before the shared recovery helper
        // obtains them in the same order. Owner and File leases remain held.
        drop(_permit);
        drop(_identity);
        self.reviewed_recover_move_locked(&input.object)?;
        let result: String = self.conn.query_row(
            "SELECT result FROM reviewed_file_moves WHERE request_id=?1",
            [request_id],
            |r| r.get(0),
        )?;
        Ok(serde_json::from_str(&result)?)
    }
}
#[cfg(test)]
#[path = "project_directory_files_reviewed_move_tests.rs"]
mod tests;
