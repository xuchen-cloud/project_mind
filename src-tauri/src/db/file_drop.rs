//! Native source intents: persistence succeeds before independent, verified Trash.
use super::{
    file_owner_move::io,
    file_versions::{self as files, CommittedVersion, GuiFileVersionIntent},
    Database,
};
use crate::agent::{
    access::RequestContext,
    errors::{AgentError, AgentResult, ErrorCode},
    models::{ObjectKind, ObjectRef, WorkspaceBinding},
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::{
    fs,
    path::{Path, PathBuf},
};
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum DropTarget {
    New {
        owner: Option<i64>,
        name: String,
    },
    CopyTo {
        owner: Option<i64>,
        name: String,
        parent_relative: String,
        parent_identity: String,
        source_stamp: String,
    },
    Update {
        document_id: i64,
        project_id: Option<i64>,
        managed_path: String,
        expected_version_number: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reviewed_location: Option<ReviewedLocation>,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReviewedLocation {
    pub parent_identity: String,
    pub file_stamp: String,
}

fn reviewed_move(payload: &PreparePayload) -> bool {
    matches!(
        &payload.target,
        DropTarget::CopyTo { .. }
            | DropTarget::Update {
                reviewed_location: Some(_),
                ..
            }
    ) || (matches!(&payload.target, DropTarget::Update { .. }) && payload.source_stamp.is_some())
}
fn check_reviewed_location(target: &DropTarget) -> AgentResult<()> {
    if let DropTarget::Update {
        managed_path,
        reviewed_location: Some(expected),
        ..
    } = target
    {
        let path = Path::new(managed_path);
        let parent = path.parent().ok_or_else(|| io("目标缺少父目录"))?;
        if super::file_drop_plan::source_stamp(parent).map_err(io)? != expected.parent_identity
            || super::file_drop_plan::source_stamp(path).map_err(io)? != expected.file_stamp
        {
            return Err(error(
                ErrorCode::RevisionConflict,
                "现有文件或所在目录已变化，请重新检查。",
            ));
        }
    }
    Ok(())
}
fn check_drop_source_stamp(source: &Path, payload: &PreparePayload) -> AgentResult<()> {
    let expected = match &payload.target {
        DropTarget::CopyTo { source_stamp, .. } => Some(source_stamp.as_str()),
        _ => payload.source_stamp.as_deref(),
    };
    if let Some(expected) = expected {
        if super::file_drop_plan::source_stamp(source).map_err(io)? != expected {
            return Err(error(
                ErrorCode::SourceChanged,
                "源文件在预检后发生变化，请重新检查。",
            ));
        }
    }
    Ok(())
}
fn drop_import_payload(intent_id: &str, hash: &str, target: &DropTarget) -> serde_json::Value {
    match target {
        DropTarget::New { owner, name } => {
            serde_json::json!({"dropIntent":intent_id,"contentHash":hash,"owner":owner,"name":name})
        }
        DropTarget::CopyTo { .. } => {
            serde_json::json!({"dropIntent":intent_id,"contentHash":hash,"target":target})
        }
        DropTarget::Update { .. } => unreachable!("Update uses version receipts"),
    }
}
impl DropTarget {
    fn owner(&self) -> Option<i64> {
        match self {
            Self::New { owner, .. } | Self::CopyTo { owner, .. } => *owner,
            Self::Update { project_id, .. } => *project_id,
        }
    }
    fn operation(&self) -> &str {
        match self {
            Self::New { .. } | Self::CopyTo { .. } => "content.create",
            _ => "file.update",
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DropResult {
    pub document_id: i64,
    pub version_number: i64,
    pub content_hash: String,
    pub no_change: bool,
    pub cleanup_warning: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recycle_name: Option<String>,
    pub old_sessions_closed: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DropPrepared {
    pub intent_id: String,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SourceDisposition {
    #[default]
    Copy,
    Move,
}
fn is_copy(value: &SourceDisposition) -> bool {
    *value == SourceDisposition::Copy
}
#[derive(Serialize, Deserialize)]
struct PreparePayload {
    binding: WorkspaceBinding,
    source: String,
    target: DropTarget,
    #[serde(default, skip_serializing_if = "is_copy")]
    source_disposition: SourceDisposition,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_stamp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    move_proof: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Intent {
    prepare: PreparePayload,
    request_id: String,
    source_identity: files::FileIdentity,
    hash: String,
    staged: String,
    update: Option<GuiFileVersionIntent>,
    quarantine: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveredMove {
    intent_id: String,
    source_path: String,
    result: DropResult,
}
// System Trash receives the quarantine basename. Keep it visible and
// searchable while never moving a replacement occupying the original path.
fn recycle_path(source: &Path, id: &str) -> PathBuf {
    let name = source.file_name().unwrap_or_default().to_string_lossy();
    let visible = format!("移入-{id}-{name}");
    source.with_file_name(if visible.len() <= 255 {
        visible
    } else {
        format!("移入-{id}")
    })
}
fn recycle_name(intent: &Intent, no_change: bool) -> Option<String> {
    if intent.prepare.source_disposition != SourceDisposition::Move || no_change {
        return None;
    }
    Some(
        Path::new(&intent.quarantine)
            .file_name()?
            .to_string_lossy()
            .into_owned(),
    )
}
pub(crate) trait SourceTrash {
    fn trash(&self, path: &Path) -> anyhow::Result<()>;
}
pub(crate) struct SystemTrash;
impl SourceTrash for SystemTrash {
    fn trash(&self, path: &Path) -> anyhow::Result<()> {
        trash::delete(path)?;
        Ok(())
    }
}
fn error(code: ErrorCode, message: &str) -> AgentError {
    AgentError::new(code, message)
}
pub(super) fn equivalent_extension(source: &Path, target: &Path) -> bool {
    fn ext(p: &Path) -> String {
        let s = p
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match s.as_str() {
            "markdown" => "md".into(),
            "jpeg" => "jpg".into(),
            "tiff" => "tif".into(),
            _ => s,
        }
    }
    let source = ext(source);
    !source.is_empty() && source == ext(target)
}
impl Database {
    /// Trusted wrapper reads this before minting its one-owner GUI grant.
    /// The intent is a locator, not authority; commit repeats binding/request/grant.
    pub(crate) fn file_drop_target(
        &self,
        binding: &WorkspaceBinding,
        request_id: &str,
        intent_id: &str,
    ) -> AgentResult<DropTarget> {
        if self.native_workspace_id.as_deref() != Some(binding.workspace_id.as_str()) {
            return Err(error(ErrorCode::WorkspaceChanged, "Drop Workspace changed"));
        }
        let stored: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT request_id,payload FROM file_drop_intents WHERE id=?1",
                [intent_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(io)?;
        let (request, json) =
            stored.ok_or_else(|| error(ErrorCode::NotFound, "Drop intent does not exist"))?;
        let intent: Intent = serde_json::from_str(&json).map_err(io)?;
        if intent.prepare.binding != *binding {
            return Err(error(ErrorCode::WorkspaceChanged, "Drop binding expired"));
        }
        if request != request_id || intent.request_id != request_id {
            return Err(error(
                ErrorCode::IdempotencyConflict,
                "Drop belongs to another request",
            ));
        }
        Ok(intent.prepare.target)
    }

    #[cfg(test)]
    pub(crate) fn file_drop_owner(
        &self,
        binding: &WorkspaceBinding,
        request_id: &str,
        intent_id: &str,
    ) -> AgentResult<Option<i64>> {
        Ok(self
            .file_drop_target(binding, request_id, intent_id)?
            .owner())
    }
    fn drop_authorize(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        target: &DropTarget,
    ) -> AgentResult<()> {
        self.file_flow_gui(request, binding)?;
        request.authorize(
            binding,
            &super::file_scope::scope(target.owner()),
            target.operation(),
        )?;
        match target {
            DropTarget::New { .. } | DropTarget::CopyTo { .. } => {
                request.require_scope_context()?
            }
            DropTarget::Update {
                document_id,
                project_id,
                ..
            } => {
                let object = ObjectRef {
                    workspace_id: binding.workspace_id.clone(),
                    scope: super::file_scope::scope(*project_id),
                    kind: ObjectKind::File,
                    id: document_id.to_string(),
                };
                let actual = self
                    .agent_resolve_object(&object, &binding.workspace_id)?
                    .ok_or_else(|| error(ErrorCode::NotFound, "Drop target no longer exists"))?;
                request.authorize_object(binding, &object, &actual, "file.update")?;
            }
        }
        Ok(())
    }
    #[cfg(test)]
    pub(crate) fn file_drop_prepare(
        &mut self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        source: &Path,
        target: DropTarget,
        source_disposition: Option<SourceDisposition>,
    ) -> AgentResult<DropPrepared> {
        self.file_drop_prepare_checked(
            request,
            binding,
            source,
            target,
            source_disposition,
            None,
            None,
        )
    }
    pub(crate) fn file_drop_prepare_checked(
        &mut self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        source: &Path,
        target: DropTarget,
        source_disposition: Option<SourceDisposition>,
        source_stamp: Option<String>,
        move_proof: Option<String>,
    ) -> AgentResult<DropPrepared> {
        self.drop_authorize(request, binding, &target)?;
        if !source.is_absolute() {
            return Err(error(
                ErrorCode::InvalidArgument,
                "Drop source must be absolute",
            ));
        }
        // Preserve lexical source in replay payload. A consumed source need not exist.
        let source_string = source
            .to_str()
            .ok_or_else(|| error(ErrorCode::InvalidArgument, "Invalid source encoding"))?
            .to_owned();
        let payload = PreparePayload {
            binding: binding.clone(),
            source: source_string,
            target,
            source_disposition: source_disposition.unwrap_or_default(),
            source_stamp,
            move_proof,
        };
        if let Some(previous) =
            self.agent_operation_replay("gui", &request.request_id, "file.drop.prepare", &payload)?
        {
            let _permit = self.file_commit_permit()?;
            return Ok(previous);
        }
        let prepare_key = format!("{:x}", Sha256::digest(request.request_id.as_bytes()));
        let _prepare_lock = self
            .file_storage_lock(&format!("file-drop-prepare/{prepare_key}"), 1, true)
            .map_err(io)?;
        // Another process may have finished while this caller waited for the request lease.
        if let Some(previous) =
            self.agent_operation_replay("gui", &request.request_id, "file.drop.prepare", &payload)?
        {
            return Ok(previous);
        }
        let pending: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT id,payload FROM file_drop_intents WHERE request_id=?1",
                [&request.request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(io)?;
        let (id, mut stored) = if let Some((id, json)) = pending {
            let value: serde_json::Value = serde_json::from_str(&json).map_err(io)?;
            if value["prepare"] != serde_json::to_value(&payload).map_err(io)? {
                return Err(error(
                    ErrorCode::IdempotencyConflict,
                    "Drop request payload changed",
                ));
            }
            (id, value)
        } else {
            if !crate::project_file_exclusions::is_project_document(
                source.file_name().and_then(|name| name.to_str()).unwrap_or(""),
            ) {
                // Stored snapshots use opaque filenames. Preserve copying a supported
                // historical document while keeping its original snapshot untouched.
                let archived_name: Option<String> = self.conn.query_row(
                    "SELECT name FROM document_versions WHERE managed_path=?1",
                    [self.encode_path_ref(source)], |row| row.get(0),
                ).optional().map_err(io)?;
                if !archived_name.as_deref().is_some_and(crate::project_file_exclusions::is_project_document) {
                    return Err(error(
                        ErrorCode::InvalidArgument,
                        "仅支持 Word、Excel、PowerPoint、PDF、HTML、Markdown 和 TXT 文档",
                    ));
                }
            }
            let target_name = match &payload.target {
                DropTarget::New { name, .. } | DropTarget::CopyTo { name, .. } => name.as_str(),
                DropTarget::Update { managed_path, .. } => Path::new(managed_path)
                    .file_name().and_then(|name| name.to_str()).unwrap_or(""),
            };
            if !crate::project_file_exclusions::is_project_document(target_name) {
                return Err(error(
                    ErrorCode::InvalidArgument,
                    "仅支持 Word、Excel、PowerPoint、PDF、HTML、Markdown 和 TXT 文档",
                ));
            }
            if let DropTarget::CopyTo {
                name,
                parent_identity,
                source_stamp,
                ..
            } = &payload.target
            {
                super::file_imports::validate_copy_leaf(name).map_err(io)?;
                if parent_identity.is_empty() || source_stamp.is_empty() {
                    return Err(error(
                        ErrorCode::InvalidArgument,
                        "Copy target requires parent and source identities",
                    ));
                }
            }
            if payload.source_disposition == SourceDisposition::Move && reviewed_move(&payload) {
                let stamp = match &payload.target {
                    DropTarget::CopyTo { source_stamp, .. } => source_stamp.as_str(),
                    _ => payload.source_stamp.as_deref().ok_or_else(|| {
                        error(ErrorCode::InvalidArgument, "移入缺少源文件预检身份")
                    })?,
                };
                let proof = payload.move_proof.as_deref().ok_or_else(|| {
                    error(
                        ErrorCode::InvalidArgument,
                        "仅可移入独立选择并核对的外部普通文件",
                    )
                })?;
                super::file_drop_plan::check_move_proof(self, binding, source, stamp, proof)
                    .map_err(io)?;
                if !super::file_drop_plan::independent_move_source(self, source).map_err(io)? {
                    return Err(error(
                        ErrorCode::ScopeDenied,
                        "此来源不可安全移入，请使用复制",
                    ));
                }
            }
            check_drop_source_stamp(source, &payload)?;
            files::regular(source).map_err(io)?;
            if fs::metadata(source).map_err(io)?.len() > crate::file_content::MAX_CONTENT {
                return Err(error(
                    ErrorCode::BudgetExceeded,
                    "Drop source exceeds the 100 MiB import limit",
                ));
            }
            let canonical = source.canonicalize().map_err(io)?;
            if let DropTarget::Update { managed_path, .. } = &payload.target {
                if !equivalent_extension(&canonical, Path::new(managed_path)) {
                    return Err(error(
                        ErrorCode::InvalidArgument,
                        "Drop format is incompatible with target File",
                    ));
                }
            }
            let base = self.workspace_root.join(".project-mind/file-drop-stage");
            files::create_owned_directories(&self.workspace_root, &base).map_err(io)?;
            let id = files::token();
            let staging = base.join(&id);
            fs::create_dir(&staging).map_err(io)?;
            let staged = staging.join("source.bin");
            let captured = (|| -> AgentResult<serde_json::Value> {
                let (hash, source_identity, _) = files::snapshot_bounded(
                    &canonical,
                    &staged,
                    Some(crate::file_content::MAX_CONTENT),
                )
                .map_err(io)?;
                check_drop_source_stamp(source, &payload)?;
                if payload.source_disposition == SourceDisposition::Move
                    && reviewed_move(&payload)
                    && !super::file_drop_plan::independent_move_source(self, source).map_err(io)?
                {
                    return Err(error(ErrorCode::ScopeDenied, "源文件已变化，无法安全移入"));
                }
                files::sync_directory(&staging).map_err(io)?;
                files::sync_directory(&base).map_err(io)?;
                let baseline = if let DropTarget::Update {
                    document_id,
                    project_id,
                    managed_path,
                    expected_version_number,
                    ..
                } = &payload.target
                {
                    self.file_version_recover_pending().map_err(io)?;
                    let _owner = self.file_project_lock(*project_id, false).map_err(io)?;
                    let _file = self.file_version_lock(*document_id).map_err(io)?;
                    let _permit = self.file_commit_permit()?;
                    self.drop_authorize(request, binding, &payload.target)?;
                    self.file_version_gui_metadata(&files::GuiFileVersionPrepare {
                        document_id: *document_id,
                        project_id: *project_id,
                        managed_path: managed_path.clone(),
                        expected_version_number: *expected_version_number,
                        source_path: None,
                    })?;
                    check_reviewed_location(&payload.target)?;
                    Some(self.move_baseline_locked(*document_id)?)
                } else {
                    None
                };
                let intent = Intent {
                    prepare: payload,
                    request_id: request.request_id.clone(),
                    source_identity,
                    hash,
                    staged: files::relative(&self.workspace_root, &staged).map_err(io)?,
                    update: None,
                    quarantine: recycle_path(&canonical, &id).to_string_lossy().into(),
                };
                let mut value = serde_json::to_value(&intent).map_err(io)?;
                value["canonical_source"] = serde_json::json!(canonical);
                value["archive_baseline"] = serde_json::to_value(baseline).map_err(io)?;
                let _permit = self.file_commit_permit()?;
                self.drop_write_intent(&id, &request.request_id, &value)?;
                Ok(value)
            })();
            match captured {
                Ok(value) => (id, value),
                Err(error) => {
                    // Only remove an unclaimed snapshot; a persisted intent owns its evidence.
                    let exists: bool = self
                        .conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM file_drop_intents WHERE id=?1)",
                            [&id],
                            |r| r.get(0),
                        )
                        .map_err(io)?;
                    if !exists {
                        fs::remove_dir_all(&staging).map_err(io)?;
                    }
                    return Err(error);
                }
            }
        };
        let mut intent: Intent = serde_json::from_value(stored.clone()).map_err(io)?;
        self.drop_authorize(request, binding, &intent.prepare.target)?;
        if let DropTarget::Update {
            document_id,
            project_id,
            managed_path,
            ..
        } = &intent.prepare.target
        {
            if stored.get("post_archive").is_none() {
                let baseline =
                    serde_json::from_value(stored["archive_baseline"].clone()).map_err(io)?;
                let object = ObjectRef {
                    workspace_id: binding.workspace_id.clone(),
                    scope: super::file_scope::scope(*project_id),
                    kind: ObjectKind::File,
                    id: document_id.to_string(),
                };
                self.file_working_drop_archive(request, binding, &object, &id, &baseline)?;
                let json: String = self
                    .conn
                    .query_row(
                        "SELECT payload FROM file_drop_intents WHERE id=?1",
                        [&id],
                        |r| r.get(0),
                    )
                    .map_err(io)?;
                stored = serde_json::from_str(&json).map_err(io)?;
            }
            let baseline: super::file_owner_move::FileMoveBaseline =
                serde_json::from_value(stored["post_archive"].clone()).map_err(io)?;
            let _owner = self.file_project_lock(*project_id, false).map_err(io)?;
            let _file = self.file_version_lock(*document_id).map_err(io)?;
            let _permit = self.file_commit_permit()?;
            self.drop_authorize(request, binding, &intent.prepare.target)?;
            let actual = self.move_baseline_locked(*document_id)?;
            if actual != baseline {
                return Err(error(
                    ErrorCode::RevisionConflict,
                    "File changed after Drop archive",
                ));
            }
            let input = files::GuiFileVersionPrepare {
                document_id: *document_id,
                project_id: *project_id,
                managed_path: managed_path.clone(),
                expected_version_number: baseline.expected_version.try_into().map_err(io)?,
                source_path: Some(
                    files::owned(&self.workspace_root, &intent.staged)
                        .map_err(io)?
                        .to_string_lossy()
                        .into(),
                ),
            };
            let metadata = self.file_version_gui_metadata(&input)?;
            intent.update = Some(GuiFileVersionIntent {
                document_id: *document_id,
                project_id: *project_id,
                managed_path: managed_path.clone(),
                expected_version_number: input.expected_version_number,
                expected_content_hash: baseline.expected_hash,
                registered_content_hash: metadata.registered_content_hash,
                new_content_hash: intent.hash.clone(),
                source_path: input.source_path,
            });
            stored["update"] = serde_json::to_value(&intent.update).map_err(io)?;
        }
        let _permit = self.file_commit_permit()?;
        let synchronous: i64 = self
            .conn
            .pragma_query_value(None, "synchronous", |r| r.get(0))
            .map_err(io)?;
        self.conn
            .pragma_update(None, "synchronous", synchronous.max(2))
            .map_err(io)?;
        let prepared = DropPrepared {
            intent_id: id.clone(),
        };
        let result = self.agent_atomic_operation(
            "gui",
            &request.request_id,
            "file.drop.prepare",
            &intent.prepare,
            |tx| {
                tx.execute(
                    "UPDATE file_drop_intents SET payload=?2 WHERE id=?1",
                    params![id, serde_json::to_string(&stored).map_err(io)?],
                )
                .map_err(io)?;
                Ok((prepared, None))
            },
        );
        self.conn
            .pragma_update(None, "synchronous", synchronous)
            .map_err(io)?;
        result
    }
    fn drop_write_intent(
        &self,
        id: &str,
        request_id: &str,
        value: &serde_json::Value,
    ) -> AgentResult<()> {
        let synchronous: i64 = self
            .conn
            .pragma_query_value(None, "synchronous", |r| r.get(0))
            .map_err(io)?;
        self.conn
            .pragma_update(None, "synchronous", synchronous.max(2))
            .map_err(io)?;
        let result = self
            .conn
            .execute(
                "INSERT INTO file_drop_intents(id,request_id,payload) VALUES(?1,?2,?3)",
                params![id, request_id, serde_json::to_string(value).map_err(io)?],
            )
            .map_err(io);
        self.conn
            .pragma_update(None, "synchronous", synchronous)
            .map_err(io)?;
        result.map(|_| ())
    }
    /// No editor seal: observe only an existing immutable native destination receipt.
    /// Trash is never repeated; an interrupted quarantine may be safely returned.
    pub(crate) fn file_drop_committed(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        intent_id: &str,
    ) -> AgentResult<Option<DropResult>> {
        self.file_flow_gui(request, binding)?;
        let target = self.file_drop_target(binding, &request.request_id, intent_id)?;
        let _intent_lock = self
            .file_storage_lock(&format!("file-drop-locks/{intent_id}"), 1, true)
            .map_err(io)?;
        let (json, previous, cleanup, warning): (String, Option<String>, String, Option<String>) =
            self.conn
                .query_row(
                    "SELECT payload,result,cleanup,warning FROM file_drop_intents WHERE id=?1",
                    [intent_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .map_err(io)?;
        let intent: Intent = serde_json::from_str(&json).map_err(io)?;
        let native_request = format!("drop-{intent_id}");
        let receipt = match &target {
            DropTarget::New { .. } | DropTarget::CopyTo { .. } => {
                let result: Option<super::file_imports::AgentFileCreateResult> = self
                    .agent_operation_replay(
                        "gui",
                        &native_request,
                        "file.create",
                        &drop_import_payload(intent_id, &intent.hash, &target),
                    )?;
                result
                    .map(|r| -> AgentResult<_> {
                        Ok(CommittedVersion {
                            document_id: r.object.id.parse().map_err(io)?,
                            version_number: i64::from(r.version_number),
                            content_hash: r.content_hash,
                            no_change: false,
                        })
                    })
                    .transpose()?
            }
            DropTarget::Update { .. } => {
                if let Some(update) = &intent.update {
                    self.file_version_drop_replay(&native_request, update)?
                } else {
                    None
                }
            }
        };
        let Some(receipt) = receipt else {
            self.drop_authorize(request, binding, &target)?;
            return Ok(None);
        };
        let owner = self
            .document_record(receipt.document_id)
            .map_err(io)?
            .project_id;
        let _owner = self.file_project_lock(owner, false).map_err(io)?;
        let _file = self
            .file_storage_lock("file-version-locks", receipt.document_id, false)
            .map_err(io)?;
        let _permit = self.file_commit_permit()?;
        let current = self.document_record(receipt.document_id).map_err(io)?;
        if current.project_id != owner {
            return Err(error(
                ErrorCode::RevisionConflict,
                "Drop destination moved during replay",
            ));
        }
        let object = ObjectRef {
            workspace_id: binding.workspace_id.clone(),
            scope: super::file_scope::scope(owner),
            kind: ObjectKind::File,
            id: receipt.document_id.to_string(),
        };
        let actual = self
            .agent_resolve_object(&object, &binding.workspace_id)?
            .ok_or_else(|| error(ErrorCode::NotFound, "Drop destination missing"))?;
        request.authorize_object(binding, &object, &actual, target.operation())?;
        let mut result = DropResult {
            document_id: receipt.document_id,
            version_number: receipt.version_number,
            content_hash: receipt.content_hash,
            no_change: receipt.no_change,
            cleanup_warning: None,
            recycle_name: recycle_name(&intent, receipt.no_change),
            old_sessions_closed: matches!(target, DropTarget::Update { .. }) && !receipt.no_change,
        };
        if let Some(previous) = previous {
            let stored: DropResult = serde_json::from_str(&previous).map_err(io)?;
            if stored.document_id != result.document_id
                || stored.version_number != result.version_number
                || stored.content_hash != result.content_hash
                || stored.no_change != result.no_change
            {
                return Err(io("Drop result does not match native destination receipt"));
            }
        }
        result.cleanup_warning = if cleanup == "attempted" {
            Some(self.drop_restore_interrupted(intent_id, &intent))
        } else {
            warning.or_else(|| {
                (cleanup != "done")
                    .then(|| "来源回收尚未完成或已中断，本次未再次回收原文件。".into())
            })
        };
        Ok(Some(result))
    }
    pub(crate) fn file_drop_commit(
        &mut self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        intent_id: &str,
        trash: &impl SourceTrash,
    ) -> AgentResult<DropResult> {
        self.file_flow_gui(request, binding)?;
        if intent_id.len() != 32 || !intent_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(error(ErrorCode::InvalidArgument, "Invalid drop intent"));
        }
        // Serialize this intent only; destination services acquire their own owner/File
        // leases and recover before fence admission. No global fence is held here.
        let _intent_lock = self
            .file_storage_lock(&format!("file-drop-locks/{intent_id}"), 1, true)
            .map_err(io)?;
        let row: Option<(String, Option<String>, String, Option<String>)> = self
            .conn
            .query_row(
                "SELECT payload,result,cleanup,warning FROM file_drop_intents WHERE id=?1",
                [intent_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(io)?;
        let (json, previous, cleanup, warning) =
            row.ok_or_else(|| error(ErrorCode::NotFound, "Drop intent does not exist"))?;
        let value: serde_json::Value = serde_json::from_str(&json).map_err(io)?;
        let intent: Intent = serde_json::from_value(value.clone()).map_err(io)?;
        let source = PathBuf::from(
            value["canonical_source"]
                .as_str()
                .ok_or_else(|| io("Missing canonical source"))?,
        );
        if &intent.prepare.binding != binding {
            return Err(error(
                ErrorCode::WorkspaceChanged,
                "Drop intent Workspace binding expired",
            ));
        }
        if intent.request_id != request.request_id {
            return Err(error(
                ErrorCode::IdempotencyConflict,
                "Drop belongs to another request",
            ));
        }
        self.drop_authorize(request, binding, &intent.prepare.target)?;
        let mut result: DropResult = if let Some(previous) = previous {
            serde_json::from_str(&previous).map_err(io)?
        } else {
            let staged = files::owned(&self.workspace_root, &intent.staged).map_err(io)?;
            if files::checksum(&staged).map_err(io)? != intent.hash {
                return Err(error(
                    ErrorCode::SourceChanged,
                    "Captured drop source changed",
                ));
            }
            let fence = self.file_commit_fence.clone().ok_or_else(|| {
                error(
                    ErrorCode::WorkspaceChanged,
                    "Drop requires the current Host commit fence",
                )
            })?;
            let mut commit_request = request.clone();
            commit_request.request_id = format!("drop-{intent_id}");
            let receipt = match &intent.prepare.target {
                DropTarget::New { owner, name } | DropTarget::CopyTo { owner, name, .. } => {
                    let file = crate::source_file_snapshot::open_regular(&staged)?;
                    let identity = files::identity(&file).map_err(io)?;
                    let mut bytes = Vec::new();
                    file.take(crate::file_content::MAX_CONTENT + 1)
                        .read_to_end(&mut bytes)
                        .map_err(io)?;
                    if bytes.len() as u64 > crate::file_content::MAX_CONTENT
                        || format!("sha256:{:x}", Sha256::digest(&bytes)) != intent.hash
                        || files::path_identity(&staged).map_err(io)? != identity
                    {
                        return Err(error(
                            ErrorCode::SourceChanged,
                            "Captured drop bytes changed during import read",
                        ));
                    }
                    let payload =
                        drop_import_payload(intent_id, &intent.hash, &intent.prepare.target);
                    let destination = match &intent.prepare.target {
                        DropTarget::CopyTo {
                            parent_relative,
                            parent_identity,
                            ..
                        } => Some((parent_relative.as_str(), parent_identity.as_str())),
                        _ => None,
                    };
                    let created = self.file_drop_import_bound(
                        &commit_request,
                        binding,
                        *owner,
                        name,
                        destination,
                        &bytes,
                        &payload,
                        &fence,
                    )?;
                    CommittedVersion {
                        document_id: created.object.id.parse().map_err(io)?,
                        version_number: i64::from(created.version_number),
                        content_hash: created.content_hash,
                        no_change: false,
                    }
                }
                DropTarget::Update { .. } => {
                    check_reviewed_location(&intent.prepare.target)?;
                    self.project_file_drop_bound(
                        &commit_request,
                        binding,
                        intent
                            .update
                            .as_ref()
                            .ok_or_else(|| io("Missing prepared update"))?,
                        &fence,
                    )?
                    .receipt
                }
            };
            let result = DropResult {
                document_id: receipt.document_id,
                version_number: receipt.version_number,
                content_hash: receipt.content_hash,
                no_change: receipt.no_change,
                cleanup_warning: None,
                recycle_name: recycle_name(&intent, receipt.no_change),
                old_sessions_closed: matches!(intent.prepare.target, DropTarget::Update { .. })
                    && !receipt.no_change,
            };
            let _permit = self.file_commit_permit()?;
            let synchronous: i64 = self
                .conn
                .pragma_query_value(None, "synchronous", |r| r.get(0))
                .map_err(io)?;
            self.conn
                .pragma_update(None, "synchronous", synchronous.max(2))
                .map_err(io)?;
            let saved = self
                .conn
                .execute(
                    "UPDATE file_drop_intents SET result=?2 WHERE id=?1",
                    params![intent_id, serde_json::to_string(&result).map_err(io)?],
                )
                .map_err(io);
            let restored = self
                .conn
                .pragma_update(None, "synchronous", synchronous)
                .map_err(io);
            saved?;
            restored?;
            result
        };
        if cleanup != "pending" {
            let _permit = self.file_commit_permit()?;
            result.cleanup_warning = if cleanup == "attempted" {
                Some(self.drop_restore_interrupted(intent_id, &intent))
            } else {
                warning
            };
            return Ok(result);
        }
        let cleanup_outcome =
            if intent.prepare.source_disposition == SourceDisposition::Move && !result.no_change {
                self.drop_cleanup(
                    request, binding, intent_id, &intent, &source, &result, trash,
                )
            } else {
                Ok(())
            };
        if let Err(e) = cleanup_outcome {
            result.cleanup_warning = Some(e);
        }
        // Captured bytes are no longer required after the destination receipt
        // and result are durable. Replay consumes result, never reimports staging.
        let stage_cleanup = (|| -> AgentResult<()> {
            let staged = files::owned(&self.workspace_root, &intent.staged).map_err(io)?;
            if staged.exists() {
                if files::checksum(&staged).map_err(io)? != intent.hash {
                    return Err(error(
                        ErrorCode::SourceChanged,
                        "Drop staging changed; retained",
                    ));
                }
                fs::remove_file(&staged).map_err(io)?;
            }
            if let Some(parent) = staged.parent() {
                if parent.exists() {
                    fs::remove_dir(parent).map_err(io)?;
                }
            }
            Ok(())
        })();
        if let Err(error) = stage_cleanup {
            let warning = result.cleanup_warning.get_or_insert_with(String::new);
            if !warning.is_empty() {
                warning.push_str("; ");
            }
            warning.push_str(&error.message);
        }
        // Target success is retained even if saving the cleanup warning itself fails.
        let state = if result.cleanup_warning.is_some() {
            "warning"
        } else {
            "done"
        };
        if let Err(e) = self.conn.execute(
            "UPDATE file_drop_intents SET cleanup=?2,warning=?3 WHERE id=?1",
            params![intent_id, state, result.cleanup_warning],
        ) {
            result.cleanup_warning = Some(format!(
                "无法记录来源回收结果：{e}；请检查原位置 {} 和隔离位置 {}，本次不会再次回收",
                source.display(),
                intent.quarantine
            ));
        }
        Ok(result)
    }
    // A new GUI opening no longer has the original request ID. Only reconcile
    // an already persisted destination whose one-shot Trash marker was set.
    pub(crate) fn file_drop_recover_interrupted(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        owner: Option<i64>,
    ) -> AgentResult<Vec<RecoveredMove>> {
        self.file_flow_gui(request, binding)?;
        self.authorize_drop_location(request, binding, owner)?;
        self.ensure_file_flow_schema().map_err(io)?;
        let ids = self
            .conn
            .prepare(
                "SELECT id FROM file_drop_intents WHERE cleanup='attempted' AND result IS NOT NULL",
            )
            .map_err(io)?
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(io)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(io)?;
        let mut reports = vec![];
        for id in ids {
            if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(io("移入记录标识无效"));
            }
            let _lock = self
                .file_storage_lock(&format!("file-drop-locks/{id}"), 1, true)
                .map_err(io)?;
            let row:Option<(String,String)>=self.conn.query_row(
                "SELECT payload,result FROM file_drop_intents WHERE id=?1 AND cleanup='attempted'",[&id],
                |row|Ok((row.get(0)?,row.get(1)?))).optional().map_err(io)?;
            let Some((json, saved)) = row else { continue };
            let intent: Intent = serde_json::from_str(&json).map_err(io)?;
            if intent.prepare.binding.workspace_id != binding.workspace_id
                || intent.prepare.source_disposition != SourceDisposition::Move
                || intent.prepare.target.owner() != owner
            {
                continue;
            }
            let mut result: DropResult = serde_json::from_str(&saved).map_err(io)?;
            if result.no_change || result.content_hash != intent.hash {
                return Err(io("无法核对移入回执"));
            }
            let _owner = self.file_project_lock(owner, false).map_err(io)?;
            let _file = self
                .file_storage_lock("file-version-locks", result.document_id, false)
                .map_err(io)?;
            let _permit = self.file_commit_permit()?;
            if self
                .document_record(result.document_id)
                .map_err(io)?
                .project_id
                != owner
            {
                continue;
            }
            self.drop_authorize(request, binding, &intent.prepare.target)?;
            result.cleanup_warning = Some(self.drop_restore_interrupted(&id, &intent));
            reports.push(RecoveredMove {
                intent_id: id,
                source_path: intent.prepare.source,
                result,
            });
        }
        Ok(reports)
    }
    fn drop_restore_interrupted(&self, id: &str, intent: &Intent) -> String {
        let source_path: String = match self.conn.query_row(
            "SELECT json_extract(payload,'$.canonical_source') FROM file_drop_intents WHERE id=?1",
            [id],
            |r| r.get(0),
        ) {
            Ok(path) => path,
            Err(e) => {
                return format!(
                    "无法核对中断回收的原位置，隔离副本未移动：{e}；隔离位置：{}",
                    intent.quarantine
                )
            }
        };
        let source = Path::new(&source_path);
        let quarantine = Path::new(&intent.quarantine);
        let attempt =
            (|| -> anyhow::Result<String> {
                if recycle_path(source, id) != quarantine
                    && source.with_file_name(format!(".pm-drop-{id}")) != quarantine
                {
                    anyhow::bail!("隔离位置与原位置不匹配");
                }
                match fs::symlink_metadata(quarantine) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(format!(
                        "来源回收曾中断，本次未重复回收。请检查原位置 {}，或在系统回收站查找 {}。",
                        source.display(),
                        quarantine.file_name().unwrap_or_default().to_string_lossy()
                    )),
                    Err(e) => return Err(e.into()),
                    Ok(_) => (),
                }
                files::regular(quarantine)?;
                if quarantine.canonicalize()? != quarantine
                    || quarantine.starts_with(self.workspace_root.canonicalize()?)
                {
                    anyhow::bail!("隔离位置已变化，未移动");
                }
                if files::path_identity(quarantine)? != intent.source_identity
                    || files::checksum(quarantine)? != intent.hash
                {
                    anyhow::bail!("隔离副本已变化，未移动");
                }
                match fs::symlink_metadata(source) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                    Err(e) => return Err(e.into()),
                    Ok(_) => {
                        return Ok(format!(
                            "来源回收曾中断；原位置已有文件，未覆盖。保存副本保留在隔离位置 {}。",
                            quarantine.display()
                        ))
                    }
                }
                files::move_exclusive(quarantine, source)?;
                files::sync_directory(
                    source
                        .parent()
                        .ok_or_else(|| anyhow::anyhow!("原文件缺少父目录"))?,
                )?;
                Ok(format!(
                    "来源回收曾中断；保存副本已安全归还原位置 {}，本次未再次回收。",
                    source.display()
                ))
            })();
        let warning = attempt.unwrap_or_else(|e| {
            format!(
                "来源回收曾中断，未再次回收：{e}。原位置：{}；隔离位置：{}",
                source.display(),
                quarantine.display()
            )
        });
        match self.conn.execute("UPDATE file_drop_intents SET cleanup='warning',warning=?2 WHERE id=?1 AND cleanup='attempted'",params![id,warning]) {
            Ok(_) => warning,
            Err(e) => format!("{warning}；无法记录找回结果：{e}"),
        }
    }
    fn drop_cleanup(
        &self,
        request: &RequestContext,
        binding: &WorkspaceBinding,
        id: &str,
        intent: &Intent,
        source: &Path,
        result: &DropResult,
        trash: &impl SourceTrash,
    ) -> Result<(), String> {
        let perform = (|| -> AgentResult<()> {
            self.file_version_recover_pending().map_err(io)?;
            let owner = self
                .document_record(result.document_id)
                .map_err(io)?
                .project_id;
            let _owner = self.file_project_lock(owner, false).map_err(io)?;
            let _file = self.file_version_lock(result.document_id).map_err(io)?;
            let _permit = self.file_commit_permit()?;
            self.drop_authorize(request, binding, &intent.prepare.target)?;
            let current = self.document_record(result.document_id).map_err(io)?;
            if current.project_id != intent.prepare.target.owner() {
                return Err(error(
                    ErrorCode::ScopeDenied,
                    "目标归属已变化，外部原文件保留",
                ));
            }
            if current.current_version_number != result.version_number {
                return Err(error(
                    ErrorCode::RevisionConflict,
                    "目标版本已变化，外部原文件保留",
                ));
            }
            let expected_path = match &intent.prepare.target {
                DropTarget::CopyTo {
                    owner,
                    name,
                    parent_relative,
                    parent_identity,
                    ..
                } => super::file_drop_plan::checked_parent(
                    self,
                    *owner,
                    parent_relative,
                    parent_identity,
                )
                .map_err(io)?
                .join(name),
                DropTarget::New { owner, name } => {
                    self.file_scope_root(*owner).map_err(io)?.join(name)
                }
                DropTarget::Update {
                    managed_path,
                    reviewed_location,
                    ..
                } => {
                    let path = PathBuf::from(managed_path);
                    if let Some(location) = reviewed_location {
                        let parent = path.parent().ok_or_else(|| io("目标缺少父目录"))?;
                        if super::file_drop_plan::source_stamp(parent).map_err(io)?
                            != location.parent_identity
                        {
                            return Err(error(
                                ErrorCode::RevisionConflict,
                                "目标目录已变化，外部原文件保留",
                            ));
                        }
                    }
                    path
                }
            };
            if Path::new(&current.managed_path) != expected_path {
                return Err(error(
                    ErrorCode::RevisionConflict,
                    "目标位置已变化，外部原文件保留",
                ));
            }
            let registered: Option<String> = self.conn.query_row("SELECT h.content_hash FROM document_versions v JOIN source_file_version_hashes h ON h.document_version_id=v.id WHERE v.document_id=?1 AND v.version_number=?2",params![result.document_id,result.version_number],|r|r.get(0)).optional().map_err(io)?;
            if registered.as_deref() != Some(result.content_hash.as_str()) {
                return Err(error(
                    ErrorCode::SourceChanged,
                    "目标版本内容未核实，外部原文件保留",
                ));
            }
            if reviewed_move(&intent.prepare)
                && (intent.prepare.move_proof.is_none()
                    || !super::file_drop_plan::independent_move_source(self, source).map_err(io)?)
            {
                return Err(error(
                    ErrorCode::ScopeDenied,
                    "来源不再满足独立外部文件移入条件，原文件保留",
                ));
            }
            let target = PathBuf::from(&current.managed_path);
            if reviewed_move(&intent.prepare) {
                let physical:String=self.conn.query_row(
                    "SELECT physical_identity FROM project_directory_files WHERE document_id=?1",
                    [result.document_id],|r|r.get(0)).map_err(io)?;
                if serde_json::to_string(&files::path_identity(&target).map_err(io)?).map_err(io)?
                    != physical
                {
                    return Err(error(
                        ErrorCode::SourceChanged,
                        "目标文件已替换，外部原文件保留",
                    ));
                }
            }
            if files::checksum(&target).map_err(io)? != result.content_hash
                || result.content_hash != intent.hash
            {
                return Err(error(
                    ErrorCode::SourceChanged,
                    "目标内容已变化，外部原文件保留",
                ));
            }
            files::regular(source).map_err(io)?;
            let canonical = source.canonicalize().map_err(io)?;
            let root = self.workspace_root.canonicalize().map_err(io)?;
            if canonical != source || canonical.starts_with(&root) {
                return Err(error(
                    ErrorCode::ScopeDenied,
                    "工作区受管来源不可回收，原文件保留",
                ));
            }
            if files::path_identity(source).map_err(io)? != intent.source_identity
                || files::checksum(source).map_err(io)? != intent.hash
            {
                return Err(error(
                    ErrorCode::SourceChanged,
                    "源文件在准备后已替换，原文件保留",
                ));
            }
            // The live source is checked for a single link at each boundary.
            // Scan registered physical aliases only at the destructive boundary.
            let mut statement=self.conn.prepare("SELECT managed_path FROM documents UNION SELECT managed_path FROM document_versions").map_err(io)?;
            for path in statement
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(io)?
            {
                let path = self.decode_path_ref(&path.map_err(io)?);
                if path.try_exists().map_err(io)?
                    && files::path_identity(&path).map_err(io)? == intent.source_identity
                {
                    return Err(error(
                        ErrorCode::ScopeDenied,
                        "来源与受管文件共用物理内容，原文件保留",
                    ));
                }
            }
            drop(statement);
            let quarantine = Path::new(&intent.quarantine);
            // A durable attempted marker prevents a process crash from repeating Trash.
            let synchronous: i64 = self
                .conn
                .pragma_query_value(None, "synchronous", |r| r.get(0))
                .map_err(io)?;
            self.conn
                .pragma_update(None, "synchronous", synchronous.max(2))
                .map_err(io)?;
            let recorded=self.conn.execute("UPDATE file_drop_intents SET cleanup='attempted' WHERE id=?1 AND cleanup='pending'",[id]).map_err(io);
            let restored = self
                .conn
                .pragma_update(None, "synchronous", synchronous)
                .map_err(io);
            let recorded = recorded?;
            restored?;
            if recorded != 1 {
                return Err(error(
                    ErrorCode::RevisionConflict,
                    "来源回收已经处理，未再次回收",
                ));
            }
            if let Err(error) = files::move_exclusive(source, quarantine) {
                // Rename can succeed even when the subsequent directory sync failed.
                if !source.try_exists().map_err(io)? {
                    let restored = self.drop_restore_interrupted(id, intent);
                    return Err(io(format!("{error}。{restored}")));
                }
                return Err(io(error));
            }
            let verify = (|| -> anyhow::Result<()> {
                files::sync_directory(source.parent().unwrap())?;
                if files::path_identity(quarantine)? != intent.source_identity
                    || files::checksum(quarantine)? != intent.hash
                {
                    anyhow::bail!("回收时源文件已变化");
                }
                Ok(())
            })();
            if let Err(reason) = verify {
                let restored = self.drop_restore_interrupted(id, intent);
                return Err(io(format!("{reason}。{restored}")));
            }
            if let Err(e) = trash.trash(quarantine) {
                let restored = files::move_exclusive(quarantine, source).map_err(io);
                if let Err(restore) = restored {
                    return Err(io(format!(
                        "移入已保存，但回收失败：{e}；副本保留在隔离位置 {}：{}",
                        quarantine.display(),
                        restore.message
                    )));
                }
                return Err(io(format!(
                    "移入已保存，但回收失败；原文件已保留在 {}：{e}",
                    source.display()
                )));
            }
            files::sync_directory(source.parent().unwrap()).map_err(io)?;
            Ok(())
        })();
        perform.map_err(|e| {
            format!(
                "{}。原文件位置：{}；隔离位置：{}",
                e.message,
                source.display(),
                intent.quarantine
            )
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::access::{Caller, ScopeGrant};
    #[test]
    fn prepared_drop_commits_before_isolated_trash() {
        let root = tempfile::tempdir().unwrap();
        let external = tempfile::tempdir().unwrap();
        let (meta, paths) = crate::workspace::create_workspace(root.path(), "password").unwrap();
        let mut db = Database::open(&paths.db_path, root.path(), None).unwrap();
        let binding = WorkspaceBinding {
            workspace_id: meta.workspace_id,
            generation: "fixture".into(),
        };
        let request = RequestContext {
            binding: binding.clone(),
            request_id: "drop".into(),
            caller: Caller::Gui,
            scope_grant: ScopeGrant {
                workspace_id: binding.workspace_id.clone(),
                workspace_content: true,
                project_ids: vec![],
                operations: vec!["content.create".into(), "file.update".into()],
                object_keys: None,
            },
        };
        let source = external.path().join("drop.md");
        std::fs::write(&source, b"drop bytes").unwrap();
        struct FixtureTrash(std::path::PathBuf);
        impl SourceTrash for FixtureTrash {
            fn trash(&self, p: &Path) -> anyhow::Result<()> {
                std::fs::rename(p, &self.0)?;
                Ok(())
            }
        }
        db.bind_file_commit_fence(std::sync::Arc::new(
            crate::workspace_commit_fence::WorkspaceCommitFence::new(),
        ));
        let intent = db
            .file_drop_prepare(
                &request,
                &binding,
                &source,
                DropTarget::New {
                    owner: None,
                    name: "drop.md".into(),
                },
                Some(SourceDisposition::Move),
            )
            .unwrap();
        let result = db
            .file_drop_commit(
                &request,
                &binding,
                &intent.intent_id,
                &FixtureTrash(external.path().join("trash.md")),
            )
            .unwrap();
        assert!(result.cleanup_warning.is_none());
        assert!(!source.exists());
        assert_eq!(
            std::fs::read(db.document_record(result.document_id).unwrap().managed_path).unwrap(),
            b"drop bytes"
        );
    }
}
#[cfg(test)]
#[path = "file_drop_copy_to_tests.rs"]
mod copy_to_tests;
#[cfg(test)]
#[path = "file_drop_tests.rs"]
mod integration_tests;
#[cfg(test)]
#[path = "file_drop_move_tests.rs"]
mod move_tests;
