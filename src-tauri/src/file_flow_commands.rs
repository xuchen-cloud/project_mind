//! Trusted GUI adapters for native owner movement and receipt-bound drop intents.
//! File I/O uses the current Host's runtime connection, outside the AppState DB lock.
use crate::db::{
    file_drop::{DropPrepared, DropResult, DropTarget, SystemTrash},
    file_owner_move::{FileMoveBaseline, FileOwnerMove, FileOwnerMoveResult},
};
use crate::{
    agent::{
        access::{Caller, RequestContext, ScopeGrant},
        errors::{AgentError, AgentResult, ErrorCode},
        models::{ObjectKind, ObjectRef, WorkspaceBinding},
    },
    committed_changes::CommittedChangePublisher,
    file_editor_coordination::OwnerMoved,
    file_version_service::BoundFileCommitStore,
    AppState,
};
use serde::Serialize;
use tauri::{Emitter, Manager, Webview};

fn caller_scope(caller: &Webview, owner: Option<i64>) -> AgentResult<()> {
    crate::project_directory::authorize_caller(caller, owner)
        .map_err(|message| AgentError::new(ErrorCode::ScopeDenied, message))
}

fn gui_request(
    binding: &WorkspaceBinding,
    request_id: &str,
    owners: &[Option<i64>],
    operations: &[&str],
) -> AgentResult<RequestContext> {
    if request_id.is_empty() || request_id.len() > 128 {
        return Err(AgentError::new(
            ErrorCode::InvalidArgument,
            "Invalid File operation identity",
        ));
    }
    if owners.iter().flatten().any(|id| *id <= 0) {
        return Err(AgentError::new(
            ErrorCode::InvalidArgument,
            "Invalid File owner",
        ));
    }
    let mut project_ids: Vec<_> = owners.iter().flatten().copied().collect();
    project_ids.sort_unstable();
    project_ids.dedup();
    Ok(RequestContext {
        binding: binding.clone(),
        request_id: request_id.into(),
        caller: Caller::Gui,
        scope_grant: ScopeGrant {
            workspace_id: binding.workspace_id.clone(),
            workspace_content: owners.contains(&None),
            project_ids,
            operations: operations
                .iter()
                .map(|operation| (*operation).into())
                .collect(),
            object_keys: None,
        },
    })
}

async fn native_task<T: Send + 'static>(
    app: tauri::AppHandle,
    binding: WorkspaceBinding,
    request_id: String,
    action: impl FnOnce(&mut crate::db::Database, &WorkspaceBinding, &str) -> AgentResult<T>
        + Send
        + 'static,
) -> AgentResult<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let host = state.gui_commit_host(&binding)?;
        let mut db = host.database()?;
        let before = db.committed_change_watermark()?;
        let result = action(&mut db, &binding, &request_id);
        // A notification read/delivery failure cannot replace a committed receipt.
        match db.committed_changes_since(&binding, &request_id, before) {
            Ok(Some(changes)) => state.publish_committed(changes),
            Ok(None) => {}
            Err(error) => eprintln!("File flow notification capture failed: {}", error.message),
        }
        result
    })
    .await
    .unwrap_or_else(|_| {
        Err(AgentError::new(
            ErrorCode::IoFailed,
            "File operation task failed",
        ))
    })
}

#[tauri::command]
pub(crate) async fn file_storage_preview(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    owner: Option<i64>,
) -> AgentResult<crate::db::file_storage_preview::FileStorageReport> {
    caller_scope(&caller, owner)?;
    native_task(
        state.app_handle.clone(),
        binding,
        format!("storage-preview:{:032x}", rand::random::<u128>()),
        move |db, binding, id| {
            let request = gui_request(binding, id, &[owner], &["source.read"])?;
            db.file_storage_preview(&request, binding, owner)
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn file_owner_move_baseline(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    document_id: i64,
    source_owner: Option<i64>,
) -> AgentResult<FileMoveBaseline> {
    caller_scope(&caller, source_owner)?;
    let request_id = format!("move-baseline:{:032x}", rand::random::<u128>());
    native_task(
        state.app_handle.clone(),
        binding,
        request_id,
        move |db, binding, id| {
            let request = gui_request(binding, id, &[source_owner], &["file.move"])?;
            db.file_owner_move_baseline(&request, binding, document_id, source_owner)
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn file_owner_move(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    request_id: String,
    input: FileOwnerMove,
) -> AgentResult<FileOwnerMoveResult> {
    let app = state.app_handle.clone();
    let window = caller.label().to_owned();
    let coordinator = state.file_editors.clone();
    native_task(app.clone(), binding, request_id, move |db, binding, id| {
        let source = file_object(binding, input.document_id, input.source_owner);
        let actual = db
            .agent_resolve_object(&source, &binding.workspace_id)?
            .ok_or_else(|| AgentError::new(ErrorCode::NotFound, "File is no longer present"))?;
        if coordinator.can_confirm(binding, &source, id, &window)? {
            caller_scope(&caller, input.source_owner)?;
        } else {
            caller_scope(&caller, crate::db::file_scope::owner(&actual.scope))?;
        }
        let mut request = gui_request(
            binding,
            id,
            &[input.source_owner, input.target_owner],
            &["file.move"],
        )?;
        request.scope_grant.object_keys = Some(vec![
            source.key()?,
            file_object(binding, input.document_id, input.target_owner).key()?,
        ]);
        // A lost IPC response must only replay the durable result; it cannot need
        // the seal already consumed by the original, successful move.
        if let Some(result) = db.file_owner_move_replay(&request, binding, &input)? {
            return Ok(result);
        }
        let guard = coordinator.take(binding, &source, id, &window)?;
        let result = db.file_owner_move(&request, binding, &input)?;
        guard.committed();
        emit_moved(&app, binding, id, source, &result);
        Ok(result)
    })
    .await
}

fn file_object(binding: &WorkspaceBinding, document_id: i64, owner: Option<i64>) -> ObjectRef {
    ObjectRef {
        workspace_id: binding.workspace_id.clone(),
        scope: crate::db::file_scope::scope(owner),
        kind: ObjectKind::File,
        id: document_id.to_string(),
    }
}
fn emit_moved(
    app: &tauri::AppHandle,
    binding: &WorkspaceBinding,
    id: &str,
    source: ObjectRef,
    result: &FileOwnerMoveResult,
) {
    let event = OwnerMoved {
        binding: binding.clone(),
        operation_id: id.into(),
        source,
        target: file_object(binding, result.document_id, result.project_id),
        old_sessions_closed: result.old_sessions_closed,
    };
    if let Err(error) = app.emit("content:owner-moved", event) {
        eprintln!("File move event delivery failed: {error}");
    }
}
fn drop_object(binding: &WorkspaceBinding, target: &DropTarget) -> Option<ObjectRef> {
    match target {
        DropTarget::Update {
            document_id,
            project_id,
            ..
        } => Some(file_object(binding, *document_id, *project_id)),
        _ => None,
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileReplaced {
    binding: WorkspaceBinding,
    operation_id: String,
    object: ObjectRef,
    version_number: i64,
    content_hash: String,
    no_change: bool,
    old_sessions_closed: bool,
}
fn emit_replaced(
    app: &tauri::AppHandle,
    binding: &WorkspaceBinding,
    id: &str,
    object: Option<ObjectRef>,
    result: &DropResult,
) {
    if let Some(object) = object {
        let event = FileReplaced {
            binding: binding.clone(),
            operation_id: id.into(),
            object,
            version_number: result.version_number,
            content_hash: result.content_hash.clone(),
            no_change: result.no_change,
            old_sessions_closed: result.old_sessions_closed,
        };
        if let Err(error) = app.emit("content:file-replaced", event) {
            eprintln!("File replacement event delivery failed: {error}");
        }
    }
}

fn drop_owner(target: &DropTarget) -> Option<i64> {
    match target {
        DropTarget::New { owner, .. } | DropTarget::CopyTo { owner, .. } => *owner,
        DropTarget::Update { project_id, .. } => *project_id,
    }
}

#[tauri::command]
pub(crate) async fn file_history_export(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    input: crate::db::file_history_export::FileHistoryExport,
) -> AgentResult<String> {
    let owner = crate::db::file_scope::owner(&input.object.scope);
    caller_scope(&caller, owner)?;
    native_task(
        state.app_handle.clone(),
        binding,
        format!("history-export:{:032x}", rand::random::<u128>()),
        move |db, binding, id| {
            let request = gui_request(binding, id, &[owner], &["source.read"])?;
            db.file_history_export(&request, binding, &input)
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn file_move_plan(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    owner: Option<i64>,
    parent_relative: String,
    sources: Vec<crate::db::file_move_plan::MoveSource>,
) -> AgentResult<Vec<crate::db::file_move_plan::MoveEntry>> {
    caller_scope(&caller, owner)?;
    native_task(
        state.app_handle.clone(),
        binding,
        format!("move-plan:{:032x}", rand::random::<u128>()),
        move |db, binding, id| {
            let request = gui_request(binding, id, &[owner], &["file.move"])?;
            request.authorize(binding, &crate::db::file_scope::scope(owner), "file.move")?;
            request.require_scope_context()?;
            db.plan_file_moves(binding, owner, &parent_relative, sources)
                .map_err(|e| AgentError::new(ErrorCode::IoFailed, format!("无法检查移动目标。{e}")))
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn file_move_reviewed(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    request_id: String,
    input: crate::db::project_directory_files::ReviewedFileMove,
) -> AgentResult<crate::db::project_directory_files::DirectoryFile> {
    let owner = crate::db::file_scope::owner(&input.object.scope);
    caller_scope(&caller, owner)?;
    if input.generation != binding.generation || input.object.workspace_id != binding.workspace_id {
        return Err(AgentError::new(
            ErrorCode::WorkspaceChanged,
            "工作区已切换，请重新拖动。",
        ));
    }
    native_task(
        state.app_handle.clone(),
        binding,
        request_id,
        move |db, binding, id| {
            let request = gui_request(binding, id, &[owner], &["file.move"])?;
            request.authorize(binding, &input.object.scope, "file.move")?;
            request.require_scope_context()?;
            db.project_file_move_reviewed(&input, id).map_err(|error| {
                let service =
                    crate::db::project_directory_files::FileServiceError::from_error(error);
                let pending = service.code == "move_pending";
                AgentError::new(
                    if pending {
                        ErrorCode::IoFailed
                    } else {
                        ErrorCode::RevisionConflict
                    },
                    service.message,
                )
                .with_details(serde_json::json!({"movePending":pending}))
            })
        },
    )
    .await
}

#[derive(Serialize)]
pub(crate) struct MoveRecovery {
    external: Vec<crate::db::file_drop::RecoveredMove>,
    internal: Vec<crate::db::project_directory_files::RecoveredInternalMove>,
}

#[tauri::command]
pub(crate) async fn file_drop_recover_interrupted(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    owner: Option<i64>,
) -> AgentResult<MoveRecovery> {
    caller_scope(&caller, owner)?;
    native_task(
        state.app_handle.clone(),
        binding,
        format!("drop-recovery:{:032x}", rand::random::<u128>()),
        move |db, binding, id| {
            let request = gui_request(
                binding,
                id,
                &[owner],
                &["content.create", "file.update", "file.move"],
            )?;
            request.authorize(binding, &crate::db::file_scope::scope(owner), "file.move")?;
            request.require_scope_context()?;
            let internal = db
                .recover_reviewed_moves(owner, &binding.generation)
                .map_err(|e| {
                    AgentError::new(ErrorCode::IoFailed, format!("无法核对中断的文件移动。{e}"))
                })?;
            let external = db.file_drop_recover_interrupted(&request, binding, owner)?;
            Ok(MoveRecovery { internal, external })
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn file_drop_plan(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    owner: Option<i64>,
    parent_relative: String,
    paths: Vec<String>,
    review_move: Option<bool>,
) -> AgentResult<crate::db::file_drop_plan::DropPlan> {
    caller_scope(&caller, owner)?;
    native_task(
        state.app_handle.clone(),
        binding,
        format!("drop-plan:{:032x}", rand::random::<u128>()),
        move |db, binding, id| {
            let request = gui_request(binding, id, &[owner], &["content.create"])?;
            db.authorize_drop_location(&request, binding, owner)?;
            if review_move == Some(true) {
                db.file_drop_plan_bound(binding, owner, &parent_relative, paths)
            } else {
                db.file_drop_plan(owner, &parent_relative, paths)
            }
            .map_err(|error| {
                AgentError::new(ErrorCode::IoFailed, format!("无法检查拖入内容。{error}"))
            })
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn file_drop_create_directory(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    request_id: String,
    input: crate::db::file_drop_directory::DropDirectory,
) -> AgentResult<String> {
    caller_scope(&caller, input.owner)?;
    native_task(
        state.app_handle.clone(),
        binding,
        request_id,
        move |db, binding, id| {
            let request = gui_request(binding, id, &[input.owner], &["content.create"])?;
            db.file_drop_create_directory(&request, binding, &input)
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn file_drop_prepare(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    request_id: String,
    source_path: String,
    target: DropTarget,
    source_disposition: Option<crate::db::file_drop::SourceDisposition>,
    source_stamp: Option<String>,
    move_proof: Option<String>,
) -> AgentResult<DropPrepared> {
    let owner = drop_owner(&target);
    caller_scope(&caller, owner)?;
    if source_disposition == Some(crate::db::file_drop::SourceDisposition::Move)
        && !matches!(
            &target,
            DropTarget::CopyTo { .. }
                | DropTarget::Update {
                    reviewed_location: Some(_),
                    ..
                }
        )
    {
        return Err(AgentError::new(
            ErrorCode::InvalidArgument,
            "请先通过移入区域核对独立的外部文件。",
        ));
    }
    let coordinator = state.file_editors.clone();
    let window = caller.label().to_owned();
    native_task(
        state.app_handle.clone(),
        binding,
        request_id,
        move |db, binding, id| {
            let request = gui_request(binding, id, &[owner], &["content.create", "file.update"])?;
            let guard = drop_object(binding, &target)
                .map(|object| coordinator.take(binding, &object, id, &window))
                .transpose()?;
            let result = db.file_drop_prepare_checked(
                &request,
                binding,
                std::path::Path::new(&source_path),
                target,
                source_disposition,
                source_stamp,
                move_proof,
            )?;
            if let Some(guard) = guard {
                guard.prepared()?;
            }
            Ok(result)
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn file_drop_commit(
    caller: Webview,
    state: tauri::State<'_, AppState>,
    binding: WorkspaceBinding,
    request_id: String,
    intent_id: String,
) -> AgentResult<DropResult> {
    let app = state.app_handle.clone();
    let coordinator = state.file_editors.clone();
    let window = caller.label().to_owned();
    native_task(app.clone(), binding, request_id, move |db, binding, id| {
        // Grant and seal derive from the verified persisted intent, never a new
        // frontend target or an arbitrary cleanup path.
        let target = db.file_drop_target(binding, id, &intent_id)?;
        let owner = drop_owner(&target);
        caller_scope(&caller, owner)?;
        let request = gui_request(binding, id, &[owner], &["content.create", "file.update"])?;
        let object = drop_object(binding, &target);
        if let Some(result) = db.file_drop_committed(&request, binding, &intent_id)? {
            // Receipt confirmation must not reload a later editor or discard its
            // newer unsaved input. Only the original commit emits replacement.
            return Ok(result);
        }
        let guard = object
            .as_ref()
            .map(|object| coordinator.take(binding, object, id, &window))
            .transpose()?;
        let result = db.file_drop_commit(&request, binding, &intent_id, &SystemTrash)?;
        if let Some(guard) = guard {
            guard.committed();
        }
        emit_replaced(&app, binding, id, object, &result);
        Ok(result)
    })
    .await
}
