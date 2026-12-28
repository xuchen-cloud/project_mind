use super::*;
use crate::{
    agent::{
        access::Caller,
        conversation::{RunPreparation, RunSettlement},
        output_runtime::StageRecordInput,
        operation_batches::OperationUndoBatchOutcome,
        outputs::OutputIntent,
        runtime::RunState,
    },
    committed_changes::{CommittedChangePublisher, CommittedChanges},
    db::file_imports::AgentFileCreateInput,
    file_text_patch::{FileTextPatch, TextEdit},
    file_version_service::{
        BoundFileCommitStore, FileCommitHost, FileVersionService, FilesystemFileReader,
    },
    models::{
        DocumentUpdateMetaInput, InternalReferenceResolveInput,
        ProjectCreateInput, TodoCreateInput, TodoScope,
    },
    workspace::{create_workspace, WorkspacePaths},
    workspace_commit_fence::WorkspaceCommitFence,
};
use std::{
    fs,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};
struct Store {
    paths: WorkspacePaths,
    binding: WorkspaceBinding,
    fence: Arc<WorkspaceCommitFence>,
    published: AtomicUsize,
}
impl CommittedChangePublisher for Store {
    fn publish_committed(&self, _: CommittedChanges) {
        self.published.fetch_add(1, Ordering::Relaxed);
    }
}
impl BoundFileCommitStore for Store {
    fn gui_commit_host(&self, binding: &WorkspaceBinding) -> AgentResult<FileCommitHost> {
        if *binding != self.binding {
            return Err(AgentError::new(ErrorCode::WorkspaceChanged, "Reopened"));
        }
        Ok(FileCommitHost::for_test(
            self.binding.clone(),
            self.paths.clone(),
            None,
            self.fence.clone(),
        ))
    }
}
struct Fixture {
    _root: tempfile::TempDir,
    store: Store,
    request: RequestContext,
    object: ObjectRef,
    creation: String,
    session: String,
    run: String,
}
fn open_db(f: &Fixture) -> Database {
    f.store
        .gui_commit_host(&f.request.binding)
        .unwrap()
        .database()
        .unwrap()
}
fn fixture() -> Fixture { fixture_scope(false) }
fn fixture_scope(workspace: bool) -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let canonical_root = root.path().canonicalize().unwrap();
    let (metadata, paths) = create_workspace(&canonical_root, "password").unwrap();
    let mut db = Database::open(&paths.db_path, &canonical_root, None).unwrap();
    db.bind_native_workspace(&metadata.workspace_id).unwrap();
    let project = db
        .project_create(ProjectCreateInput {
            name: "File recovery".into(),
            summary: None,
            status: None,
        })
        .unwrap();
    let binding = WorkspaceBinding {
        workspace_id: metadata.workspace_id,
        generation: "one".into(),
    };
    let mut request = RequestContext {
        binding: binding.clone(),
        caller: Caller::Gui,
        request_id: "session".into(),
        scope_grant: ScopeGrant {
            object_keys: None,
            workspace_id: binding.workspace_id.clone(),
            workspace_content: workspace,
            project_ids: if workspace { vec![] } else { vec![project.id] },
            operations: [
                "operation.read",
                "operation.undo",
                "operation.restore_created",
                "content.create",
                "file.update",
                "file.restore",
                "source.read",
                "session.read",
                "session.write",
                "run.start",
                "output.stage",
                "output.read",
                "output.commit",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect(),
        },
    };
    let scope = if workspace { Scope::Workspace } else { Scope::Project { project_id: project.id } };
    let session = db
        .agent_session_create(&request, &binding, &scope, "Files", "pi", None)
        .unwrap();
    let run = "a".repeat(32);
    db.agent_run_prepare(
        &request,
        &binding,
        &session.id,
        "initial-run",
        &RunPreparation {
            run_id: run.clone(),
            context_manifest: json!({"scope":scope,"mode":"collaborate"}),
        },
    )
    .unwrap();
    db.agent_run_start(&request, &binding, &run).unwrap();
    request.caller = Caller::BuiltinRun {
        run_id: run.clone(),
    };
    request.request_id = "stage-create".into();
    let input = AgentFileCreateInput {
        project_id: if workspace { None } else { Some(project.id) },
        safe_name: "result.txt".into(),
        utf8_content: "Before bytes\r\n".into(),
    };
    let output = db
        .agent_output_stage_record(
            &request,
            &binding,
            &StageRecordInput {
                intent: OutputIntent::FileCreate {
                    project_id: input.project_id,
                    safe_name: input.safe_name.clone(),
                    utf8_content: input.utf8_content.clone(),
                },
                sources: vec![],
            },
        )
        .unwrap();
    let prepared = db
        .agent_output_commit_prepare(&request, &binding, &output.staged.id, 1)
        .unwrap();
    request.request_id = prepared.commit_request_id;
    let fence = Arc::new(WorkspaceCommitFence::new());
    let created = db
        .agent_file_create_bound(&request, &binding, &input, &fence)
        .unwrap();
    request.caller = Caller::Gui;
    request.request_id = "recovery".into();
    Fixture {
        _root: root,
        store: Store {
            paths,
            binding,
            fence,
            published: AtomicUsize::new(0),
        },
        request,
        object: created.object,
        creation: created.operation_id,
        session: session.id,
        run,
    }
}
// Manual edits now reach the version chain through the directory service.
// To return to identical bytes the user must first save a different revision.
fn register_manual_edit(db: &Database, f: &Fixture, bytes: &[u8]) {
    let current = db.document_record(file_id(&f.object).unwrap()).unwrap();
    fs::write(&current.managed_path, bytes).unwrap();
    let updated = db.project_file_resolve(&f.object).unwrap();
    assert_eq!(updated.state, "ready");
    assert_eq!(i64::from(updated.version_number), current.current_version_number);
    let saved = db.file_working_archive(&f.request, &f.request.binding, &f.object, 0, true).unwrap();
    assert_eq!(saved.archived_version_number, current.current_version_number + 1);
}

fn modify(f: &Fixture) -> OperationEntry {
    modify_text(f, "Before", "Agent after")
}
fn modify_text(f: &Fixture, old_text: &str, new_text: &str) -> OperationEntry {
    let db = open_db(f);
    let current = db.document_record(file_id(&f.object).unwrap()).unwrap();
    let (hash, _) = registered_version(
        &db.conn,
        &f.object,
        &current_version(&db, file_id(&f.object).unwrap()),
        current.current_version_number as u64,
    )
    .unwrap();
    let patch = FileTextPatch {
        object: f.object.clone(),
        expected_version_number: current.current_version_number as u32,
        expected_content_hash: hash,
        edits: Some(vec![TextEdit {
            old_text: old_text.into(),
            new_text: new_text.into(),
            occurrence: None,
        }]),
        append_text: None,
    };
    let mut request = f.request.clone();
    request.caller = Caller::BuiltinRun {
        run_id: f.run.clone(),
    };
    request.request_id = format!("stage-modify-{}", current.current_version_number);
    let output = db
        .agent_output_stage_record(
            &request,
            &request.binding,
            &StageRecordInput {
                intent: OutputIntent::FilePatch {
                    patch: patch.clone(),
                },
                sources: vec![],
            },
        )
        .unwrap();
    let prepared = db
        .agent_output_commit_prepare(&request, &request.binding, &output.staged.id, 1)
        .unwrap();
    request.request_id = prepared.commit_request_id;
    drop(db);
    FileVersionService::new(&f.store, &FilesystemFileReader)
        .patch_text(&request, &patch)
        .unwrap();
    let db = open_db(f);
    let op: String = db
        .conn
        .query_row(
            "SELECT operation_id FROM agent_operation_receipts WHERE request_id=?1",
            [&request.request_id],
            |r| r.get(0),
        )
        .unwrap();
    db.agent_operation_get(&f.request, &f.request.binding, &op)
        .unwrap()
}
fn current_version(db: &Database, id: i64) -> String {
    db.conn.query_row("SELECT CAST(v.id AS TEXT) FROM document_versions v JOIN documents d ON d.id=v.document_id AND d.current_version_number=v.version_number WHERE d.id=?1",[id],|r|r.get(0)).unwrap()
}
fn count(db: &Database, table: &str) -> i64 {
    db.conn
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}
fn undo_input(entry: &OperationEntry) -> OperationUndoInput {
    OperationUndoInput {
        operation_id: entry.operation_id.clone(),
        expected_head_revision: entry.after_revision.unwrap(),
    }
}
fn withdraw(f: &Fixture) -> RecordWithdrawalInput {
    RecordWithdrawalInput {
        creation_operation_id: f.creation.clone(),
    }
}

fn batch(f: &Fixture, entries: &[&OperationEntry]) -> OperationUndoBatchInput {
    OperationUndoBatchInput {
        run_id: f.run.clone(),
        operation_ids: entries.iter().map(|e| e.operation_id.clone()).collect(),
    }
}
fn version_bytes(db: &Database, version: &str) -> Vec<u8> {
    fs::read(
        db.document_version_record(version.parse().unwrap())
            .unwrap()
            .managed_path,
    )
    .unwrap()
}

fn withdraw_creation_group(f: &Fixture, ids: &[&str]) -> AgentResult<RecordWithdrawalResult> {
    let db = open_db(f);
    let input = OperationUndoBatchInput {
        run_id: f.run.clone(),
        operation_ids: ids.iter().map(|id| (*id).to_owned()).collect(),
    };
    let plan = db.agent_operation_undo_batch_plan(&f.request, &f.request.binding, &input)?;
    assert_eq!(plan.groups.len(), 1);
    let tx = Transaction::new_unchecked(&db.conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(io_error)?;
    let group = &plan.groups[0];
    let result = creation_group_apply(&db, &tx, &f.request, &f.request.binding, group)?;
    tx.commit().map_err(io_error)?;
    Ok(result)
}

#[test]
fn creation_group_withdraw_restore_keeps_latest_bytes_and_all_versions() {
    let mut f = fixture();
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Second result");
    let ids = [
        &f.creation[..],
        &first.operation_id[..],
        &last.operation_id[..],
    ];
    let db = open_db(&f);
    let id = file_id(&f.object).unwrap();
    let head = db.document_record(id).unwrap();
    let path = head.managed_path.clone();
    let metadata = agent_file_creation_metadata(&db.conn, id).unwrap();
    let bytes = fs::read(&path).unwrap();
    let hash = file_versions::checksum(Path::new(&path)).unwrap();
    let history: Vec<Vec<u8>> = [
        db.agent_operation_get(&f.request, &f.request.binding, &f.creation)
            .unwrap()
            .after_snapshot_ref
            .unwrap(),
        first.after_snapshot_ref.clone().unwrap(),
        last.after_snapshot_ref.clone().unwrap(),
    ]
    .iter()
    .map(|version| version_bytes(&db, version))
    .collect();
    let versions = count(&db, "document_versions");
    let watermark = db.committed_change_watermark().unwrap();
    drop(db);
    let hidden = withdraw_creation_group(&f, &ids).unwrap();
    assert!(hidden.withdrawn);
    let db = open_db(&f);
    assert_eq!(count(&db, "agent_visible_files"), 0);
    assert_eq!(count(&db, "documents"), 1);
    assert_eq!(count(&db, "document_versions"), versions);
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert_eq!(file_versions::checksum(Path::new(&path)).unwrap(), hash);
    for (version, expected) in [
        db.agent_operation_get(&f.request, &f.request.binding, &f.creation)
            .unwrap()
            .after_snapshot_ref
            .unwrap(),
        first.after_snapshot_ref.clone().unwrap(),
        last.after_snapshot_ref.clone().unwrap(),
    ]
    .iter()
    .zip(history.iter())
    {
        assert_eq!(version_bytes(&db, version), *expected);
    }
    assert_eq!(db.committed_change_watermark().unwrap(), watermark + 1);
    for operation_id in ids {
        let saved = db
            .agent_operation_get(&f.request, &f.request.binding, operation_id)
            .unwrap();
        assert_eq!(saved.undo_state, "undone");
        assert_eq!(
            saved.undo_operation_id.as_deref(),
            Some(hidden.operation_id.as_str())
        );
    }
    let watermark = db.committed_change_watermark().unwrap();
    drop(db);
    assert_eq!(
        withdraw_creation_group(&f, &ids).unwrap().operation_id,
        hidden.operation_id
    );
    assert_eq!(open_db(&f).committed_change_watermark().unwrap(), watermark);
    f.request.request_id = "creation-group-restore".into();
    let db = open_db(&f);
    let restored = db
        .agent_file_creation_restore(
            &f.request,
            &f.request.binding,
            &RecordRestoreInput {
                creation_operation_id: f.creation.clone(),
                expected_withdrawal_revision: hidden.revision,
            },
        )
        .unwrap();
    assert!(!restored.withdrawn);
    assert_eq!(count(&db, "agent_visible_files"), 1);
    assert_eq!(count(&db, "document_versions"), versions);
    assert_eq!(
        agent_file_creation_metadata(&db.conn, id).unwrap(),
        metadata
    );
    assert_eq!(fs::read(&path).unwrap(), bytes);
    for (version, expected) in [
        db.agent_operation_get(&f.request, &f.request.binding, &f.creation)
            .unwrap()
            .after_snapshot_ref
            .unwrap(),
        first.after_snapshot_ref.clone().unwrap(),
        last.after_snapshot_ref.clone().unwrap(),
    ]
    .iter()
    .zip(history.iter())
    {
        assert_eq!(version_bytes(&db, version), *expected);
    }
    assert_eq!(
        db.document_record(id).unwrap().current_version_number,
        head.current_version_number
    );
    drop(db);
    f.request.request_id = "creation-group-restore-repeat".into();
    let db = open_db(&f);
    assert_eq!(
        db.agent_file_creation_restore(
            &f.request,
            &f.request.binding,
            &RecordRestoreInput {
                creation_operation_id: f.creation.clone(),
                expected_withdrawal_revision: hidden.revision
            }
        )
        .unwrap()
        .operation_id,
        restored.operation_id
    );
}

#[test]
fn creation_group_rejects_manual_metadata_bytes_and_version_without_partial_withdrawal() {
    for reason in ["metadata", "bytes", "version"] {
        let f = fixture();
        let first = modify(&f);
        let last = modify_text(&f, "Agent after", "Second result");
        let ids = [
            &f.creation[..],
            &first.operation_id[..],
            &last.operation_id[..],
        ];
        let mut db = open_db(&f);
        let id = file_id(&f.object).unwrap();
        let current = db.document_record(id).unwrap();
        match reason {
            "metadata" => {
                db.document_update_meta(DocumentUpdateMetaInput {
                    document_id: id,
                    base_name: None,
                    is_starred: Some(true),
                    tag_ids: None,
                })
                .unwrap();
            }
            "bytes" => fs::write(&current.managed_path, b"Manual bytes").unwrap(),
            _ => {
                let same = fs::read(&current.managed_path).unwrap();
                register_manual_edit(&db, &f, b"Interim manual edit");
                register_manual_edit(&db, &f, &same);
            }
        }
        let watermark = db.committed_change_watermark().unwrap();
        let versions = count(&db, "document_versions");
        drop(db);
        assert_eq!(
            withdraw_creation_group(&f, &ids).unwrap_err().code,
            if reason == "bytes" {
                ErrorCode::FileChangedUnregistered
            } else {
                ErrorCode::UndoConflict
            }
        );
        let db = open_db(&f);
        assert_eq!(count(&db, "agent_object_withdrawals"), 0);
        assert_eq!(count(&db, "document_versions"), versions);
        assert_eq!(db.committed_change_watermark().unwrap(), watermark);
        for operation_id in ids {
            assert_eq!(
                db.agent_operation_get(&f.request, &f.request.binding, operation_id)
                    .unwrap()
                    .undo_state,
                "available"
            );
        }
    }
}

#[test]
fn creation_group_respects_planner_conflict_for_omitted_native_version() {
    let f = fixture();
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Second result");
    let ids = [&f.creation[..], &last.operation_id[..]];
    let db = open_db(&f);
    let watermark = db.committed_change_watermark().unwrap();
    let plan = db
        .agent_operation_undo_batch_plan(
            &f.request,
            &f.request.binding,
            &OperationUndoBatchInput {
                run_id: f.run.clone(),
                operation_ids: ids.iter().map(|id| (*id).to_owned()).collect(),
            },
        )
        .unwrap();
    assert!(!plan.groups[0].conflicts.is_empty());
    drop(db);
    assert_eq!(
        withdraw_creation_group(&f, &ids).unwrap_err().code,
        ErrorCode::UndoConflict
    );
    let db = open_db(&f);
    assert_eq!(count(&db, "agent_object_withdrawals"), 0);
    assert_eq!(db.committed_change_watermark().unwrap(), watermark);
    assert_eq!(
        db.agent_operation_get(&f.request, &f.request.binding, &first.operation_id)
            .unwrap()
            .undo_state,
        "available"
    );
}

#[test]
fn creation_group_receipt_failure_rolls_back_visibility_and_every_original() {
    let f = fixture();
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Second result");
    let ids = [
        &f.creation[..],
        &first.operation_id[..],
        &last.operation_id[..],
    ];
    let db = open_db(&f);
    let watermark = db.committed_change_watermark().unwrap();
    db.conn.execute_batch(&format!("CREATE TRIGGER reject_creation_group_tail BEFORE UPDATE OF undo_state ON agent_operation_receipts WHEN OLD.operation_id='{}' AND NEW.undo_state='undone' BEGIN SELECT RAISE(ABORT,'tail unavailable'); END;",last.operation_id)).unwrap();
    drop(db);
    assert_eq!(
        withdraw_creation_group(&f, &ids).unwrap_err().code,
        ErrorCode::IoFailed
    );
    let db = open_db(&f);
    assert_eq!(count(&db, "agent_object_withdrawals"), 0);
    assert_eq!(db.committed_change_watermark().unwrap(), watermark);
    for operation_id in ids {
        assert_eq!(
            db.agent_operation_get(&f.request, &f.request.binding, operation_id)
                .unwrap()
                .undo_state,
            "available"
        );
    }
}

#[test]
fn file_group_undo_restores_once_and_all_originals_replay_the_same_receipt() {
    let mut f = fixture();
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Second result");
    f.request
        .scope_grant
        .operations
        .retain(|op| op != "file.restore" && op != "file.update" && op != "source.read");
    let input = batch(&f, &[&last, &first]);
    let db = open_db(&f);
    let watermark = db.committed_change_watermark().unwrap();
    drop(db);
    let result = crate::agent::file_undo::undo_file_group(&f.store, &f.request, &input).unwrap();
    let db = open_db(&f);
    assert_eq!(
        (result.before_version_number, result.after_version_number),
        (3, 4)
    );
    assert_eq!(count(&db, "document_versions"), 4);
    assert_eq!(
        fs::read(
            db.document_record(file_id(&f.object).unwrap())
                .unwrap()
                .managed_path
        )
        .unwrap(),
        b"Before bytes\r\n"
    );
    assert_eq!(
        version_bytes(&db, first.before_snapshot_ref.as_deref().unwrap()),
        b"Before bytes\r\n"
    );
    assert_eq!(
        version_bytes(&db, first.after_snapshot_ref.as_deref().unwrap()),
        b"Agent after bytes\r\n"
    );
    assert_eq!(
        version_bytes(&db, last.after_snapshot_ref.as_deref().unwrap()),
        b"Second result bytes\r\n"
    );
    let context: String = db
        .conn
        .query_row(
            "SELECT output_context_json FROM agent_operation_receipts WHERE operation_id=?1",
            [&result.operation_id],
            |r| r.get(0),
        )
        .unwrap();
    let context: Value = decode(&context).unwrap();
    assert_eq!(context["recovery"], "file.chain_undo");
    assert_eq!(
        context["originalOperationIds"],
        json!([first.operation_id, last.operation_id])
    );
    assert_eq!(db.committed_change_watermark().unwrap(), watermark + 1);
    for original in [&first, &last] {
        let saved = db
            .agent_operation_get(&f.request, &f.request.binding, &original.operation_id)
            .unwrap();
        assert_eq!(saved.undo_state, "undone");
        assert_eq!(
            saved.undo_operation_id.as_deref(),
            Some(result.operation_id.as_str())
        );
        assert_eq!(saved.before_revision, original.before_revision);
        assert_eq!(saved.after_revision, original.after_revision);
        assert_eq!(saved.before_snapshot_ref, original.before_snapshot_ref);
        assert_eq!(saved.after_snapshot_ref, original.after_snapshot_ref);
    }
    let after_watermark = db.committed_change_watermark().unwrap();
    drop(db);
    let replay = crate::agent::file_undo::undo_file_group(&f.store, &f.request, &input).unwrap();
    assert_eq!(replay.operation_id, result.operation_id);
    for original in [&first, &last] {
        let single =
            crate::agent::file_undo::undo_file(&f.store, &f.request, &undo_input(original))
                .unwrap();
        assert_eq!(single.operation_id, result.operation_id);
        assert_eq!(single.original_operation_id, original.operation_id);
        assert_eq!(single.after_version_number, 4);
    }
    let db = open_db(&f);
    assert_eq!(count(&db, "document_versions"), 4);
    assert_eq!(db.committed_change_watermark().unwrap(), after_watermark);
}

#[test]
fn file_group_undo_net_zero_settles_without_another_version_or_change() {
    let f = fixture();
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Before");
    let db = open_db(&f);
    let watermark = db.committed_change_watermark().unwrap();
    drop(db);
    let input = batch(&f, &[&first, &last]);
    let result = crate::agent::file_undo::undo_file_group(&f.store, &f.request, &input).unwrap();
    let db = open_db(&f);
    assert_eq!(
        (result.before_version_number, result.after_version_number),
        (3, 3)
    );
    assert_eq!(result.before_version_id, result.after_version_id);
    assert_eq!(count(&db, "document_versions"), 3);
    assert_eq!(db.committed_change_watermark().unwrap(), watermark);
    let receipt: CommittedVersion = previous(&db.conn, &result.operation_id).unwrap();
    assert!(receipt.no_change);
    for original in [&first, &last] {
        let saved = db
            .agent_operation_get(&f.request, &f.request.binding, &original.operation_id)
            .unwrap();
        assert_eq!(saved.undo_state, "undone");
        assert_eq!(
            saved.undo_operation_id.as_deref(),
            Some(result.operation_id.as_str())
        );
    }
    drop(db);
    assert_eq!(
        crate::agent::file_undo::undo_file_group(&f.store, &f.request, &input)
            .unwrap()
            .operation_id,
        result.operation_id
    );
    assert_eq!(
        crate::agent::file_undo::undo_file(&f.store, &f.request, &undo_input(&first))
            .unwrap()
            .operation_id,
        result.operation_id
    );
}

#[test]
fn file_group_undo_rejects_external_later_version_metadata_and_omitted_operations() {
    for reason in ["external", "later-version", "metadata", "omitted"] {
        let f = fixture();
        let first = modify(&f);
        let second = modify_text(&f, "Agent after", "Second result");
        let last = if reason == "omitted" {
            modify_text(&f, "Second result", "Third result")
        } else {
            second.clone()
        };
        let mut db = open_db(&f);
        let current = db.document_record(file_id(&f.object).unwrap()).unwrap();
        match reason {
            "external" => fs::write(&current.managed_path, b"External user content").unwrap(),
            "later-version" => {
                register_manual_edit(&db, &f, b"Later manual version");
            }
            "metadata" => {
                db.document_update_meta(DocumentUpdateMetaInput {
                    document_id: current.id,
                    base_name: None,
                    is_starred: Some(true),
                    tag_ids: None,
                })
                .unwrap();
            }
            _ => {}
        }
        let current = db.document_record(current.id).unwrap();
        let bytes = fs::read(&current.managed_path).unwrap();
        let versions = count(&db, "document_versions");
        let watermark = db.committed_change_watermark().unwrap();
        let input = batch(&f, &[&first, &last]);
        drop(db);
        let error =
            crate::agent::file_undo::undo_file_group(&f.store, &f.request, &input).unwrap_err();
        assert_eq!(
            error.code,
            if reason == "external" {
                ErrorCode::FileChangedUnregistered
            } else {
                ErrorCode::UndoConflict
            }
        );
        let db = open_db(&f);
        assert_eq!(count(&db, "document_versions"), versions);
        assert_eq!(db.committed_change_watermark().unwrap(), watermark);
        assert_eq!(fs::read(&current.managed_path).unwrap(), bytes);
        for original in [&first, &second, &last] {
            assert_eq!(
                db.agent_operation_get(&f.request, &f.request.binding, &original.operation_id)
                    .unwrap()
                    .undo_state,
                "available"
            );
        }
    }
}

#[test]
fn file_group_undo_receipt_hook_failure_rolls_back_the_entire_native_restore() {
    let f = fixture();
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Second result");
    let db = open_db(&f);
    let current = db.document_record(file_id(&f.object).unwrap()).unwrap();
    let bytes = fs::read(&current.managed_path).unwrap();
    let watermark = db.committed_change_watermark().unwrap();
    let receipts = count(&db, "agent_operation_receipts");
    // Fail after the first original has already been updated in this same tx.
    db.conn.execute_batch(&format!("CREATE TRIGGER reject_second_chain_undo BEFORE UPDATE OF undo_state ON agent_operation_receipts WHEN OLD.operation_id='{}' AND NEW.undo_state='undone' BEGIN SELECT RAISE(ABORT,'second receipt unavailable'); END;",last.operation_id)).unwrap();
    drop(db);
    assert_eq!(
        crate::agent::file_undo::undo_file_group(
            &f.store,
            &f.request,
            &batch(&f, &[&first, &last])
        )
        .unwrap_err()
        .code,
        ErrorCode::IoFailed
    );
    let db = open_db(&f);
    assert_eq!(count(&db, "document_versions"), 3);
    assert_eq!(count(&db, "agent_operation_receipts"), receipts);
    assert_eq!(db.committed_change_watermark().unwrap(), watermark);
    assert_eq!(fs::read(&current.managed_path).unwrap(), bytes);
    for original in [&first, &last] {
        let saved = db
            .agent_operation_get(&f.request, &f.request.binding, &original.operation_id)
            .unwrap();
        assert_eq!(saved.undo_state, "available");
        assert_eq!(saved.undo_operation_id, None);
    }
    assert_eq!(
        version_bytes(&db, first.before_snapshot_ref.as_deref().unwrap()),
        b"Before bytes\r\n"
    );
    assert_eq!(
        version_bytes(&db, first.after_snapshot_ref.as_deref().unwrap()),
        b"Agent after bytes\r\n"
    );
}

#[test]
fn file_group_undo_replay_keeps_a_later_manual_version_intact() {
    let f = fixture();
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Second result");
    let input = batch(&f, &[&first, &last]);
    let undo = crate::agent::file_undo::undo_file_group(&f.store, &f.request, &input).unwrap();
    let db = open_db(&f);
    register_manual_edit(&db, &f, b"Later user version");
    let current = db.document_record(file_id(&f.object).unwrap()).unwrap();
    let watermark = db.committed_change_watermark().unwrap();
    drop(db);
    assert_eq!(
        crate::agent::file_undo::undo_file_group(&f.store, &f.request, &input)
            .unwrap()
            .operation_id,
        undo.operation_id
    );
    assert_eq!(
        crate::agent::file_undo::undo_file(&f.store, &f.request, &undo_input(&first))
            .unwrap()
            .operation_id,
        undo.operation_id
    );
    let db = open_db(&f);
    assert_eq!(count(&db, "document_versions"), 5);
    assert_eq!(
        db.document_record(current.id)
            .unwrap()
            .current_version_number,
        5
    );
    assert_eq!(
        fs::read(current.managed_path).unwrap(),
        b"Later user version"
    );
    assert_eq!(db.committed_change_watermark().unwrap(), watermark);
}

#[test]
fn file_group_undo_requires_each_original_receipt_authority() {
    let f = fixture();
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Second result");
    let db = open_db(&f);
    db.conn.execute("UPDATE agent_operation_receipts SET output_context_json=json_set(output_context_json,'$.originalGrant.operations',json('[]')) WHERE operation_id=?1", [&first.operation_id]).unwrap();
    let watermark = db.committed_change_watermark().unwrap();
    drop(db);
    assert_eq!(
        crate::agent::file_undo::undo_file_group(
            &f.store,
            &f.request,
            &batch(&f, &[&first, &last])
        )
        .unwrap_err()
        .code,
        ErrorCode::ScopeDenied
    );
    let db = open_db(&f);
    assert_eq!(count(&db, "document_versions"), 3);
    assert_eq!(db.committed_change_watermark().unwrap(), watermark);
    for original in [&first, &last] {
        assert_eq!(
            db.agent_operation_get(&f.request, &f.request.binding, &original.operation_id)
                .unwrap()
                .undo_state,
            "available"
        );
    }
}

#[test]
fn file_undo_restores_preoperation_bytes_as_new_version_and_replays_actual_receipt() {
    let mut f = fixture();
    let original = modify(&f);
    f.request
        .scope_grant
        .operations
        .retain(|op| op != "file.restore" && op != "file.update" && op != "source.read");
    let result =
        crate::agent::file_undo::undo_file(&f.store, &f.request, &undo_input(&original)).unwrap();
    let db = open_db(&f);
    let current = db.document_record(file_id(&f.object).unwrap()).unwrap();
    assert_eq!(result.before_version_number, 2);
    assert_eq!(result.after_version_number, 3);
    assert_eq!(
        fs::read(&current.managed_path).unwrap(),
        b"Before bytes\r\n"
    );
    assert_eq!(count(&db, "document_versions"), 3);
    let after = db
        .document_version_record(
            original
                .after_snapshot_ref
                .as_deref()
                .unwrap()
                .parse()
                .unwrap(),
        )
        .unwrap();
    assert_eq!(
        fs::read(after.managed_path).unwrap(),
        b"Agent after bytes\r\n"
    );
    let original = db
        .agent_operation_get(&f.request, &f.request.binding, &original.operation_id)
        .unwrap();
    assert_eq!(original.undo_state, "undone");
    assert_eq!(
        original.undo_operation_id.as_deref(),
        Some(result.operation_id.as_str())
    );
    let watermark = db.committed_change_watermark().unwrap();
    drop(db);
    f.request.request_id = "new-request-same-undo".into();
    let repeated =
        crate::agent::file_undo::undo_file(&f.store, &f.request, &undo_input(&original)).unwrap();
    assert_eq!(repeated.operation_id, result.operation_id);
    assert_eq!(open_db(&f).committed_change_watermark().unwrap(), watermark);
    assert_eq!(f.store.published.load(Ordering::Relaxed), 2);
}
#[test]
fn file_undo_rejects_same_bytes_manual_new_version_and_unregistered_external_bytes() {
    for manual in [false, true] {
        let f = fixture();
        let original = modify(&f);
        let db = open_db(&f);
        let current = db.document_record(file_id(&f.object).unwrap()).unwrap();
        if manual {
            let same = fs::read(&current.managed_path).unwrap();
            register_manual_edit(&db, &f, b"Interim manual edit");
            register_manual_edit(&db, &f, &same);
        } else {
            fs::write(&current.managed_path, b"Unregistered external bytes").unwrap();
        }
        let head = db.document_record(current.id).unwrap();
        let bytes = fs::read(&head.managed_path).unwrap();
        let watermark = db.committed_change_watermark().unwrap();
        let versions = count(&db, "document_versions");
        drop(db);
        let error =
            crate::agent::file_undo::undo_file(&f.store, &f.request, &undo_input(&original))
                .unwrap_err();
        assert_eq!(
            error.code,
            if manual {
                ErrorCode::UndoConflict
            } else {
                ErrorCode::FileChangedUnregistered
            }
        );
        let db = open_db(&f);
        assert_eq!(count(&db, "document_versions"), versions);
        assert_eq!(db.committed_change_watermark().unwrap(), watermark);
        assert_eq!(fs::read(head.managed_path).unwrap(), bytes);
        assert_eq!(
            db.agent_operation_get(&f.request, &f.request.binding, &original.operation_id)
                .unwrap()
                .undo_state,
            "available"
        );
    }
}
#[test]
fn file_creation_withdraw_restore_retains_identity_versions_bytes_and_history_authority() {
    let mut f = fixture();
    let db = open_db(&f);
    let id = file_id(&f.object).unwrap();
    let current = db.document_record(id).unwrap();
    let version = current_version(&db, id);
    let hash = baseline(
        &db.conn,
        &db.agent_operation_get(&f.request, &f.request.binding, &f.creation)
            .unwrap(),
    )
    .unwrap();
    let watermark = db.committed_change_watermark().unwrap();
    let hidden = db
        .agent_file_creation_withdraw(&f.request, &f.request.binding, &withdraw(&f))
        .unwrap();
    assert!(hidden.withdrawn);
    assert_eq!(count(&db, "agent_visible_files"), 0);
    assert_eq!(count(&db, "documents"), 1);
    assert_eq!(count(&db, "document_versions"), 1);
    assert_eq!(
        fs::read(&current.managed_path).unwrap(),
        b"Before bytes\r\n"
    );
    assert_eq!(db.committed_change_watermark().unwrap(), watermark + 1);
    assert_eq!(
        db.source_read_object(&f.request, &f.request.binding, &f.object)
            .unwrap_err()
            .code,
        ErrorCode::ObjectWithdrawn
    );
    db.source_read_historical_file(&f.request, &f.request.binding, &f.object)
        .unwrap();
    let fixed = crate::source_service::SourceReadTarget {
        object: f.object.clone(),
        revision: Some(hash.clone()),
        file_version: Some(1),
        record_version: None,
    };
    assert_eq!(
        db.source_file_plan(&f.request, &f.request.binding, &fixed)
            .unwrap_err()
            .code,
        ErrorCode::ObjectWithdrawn
    );
    assert_eq!(
        db.source_file_history_plan(&f.request, &f.request.binding, &fixed)
            .unwrap()
            .registered_hash,
        hash
    );
    for caller in [
        Caller::BuiltinRun {
            run_id: f.run.clone(),
        },
        Caller::Connection {
            grant_id: "fixed-history".into(),
        },
    ] {
        let mut ai = f.request.clone();
        ai.caller = caller;
        assert_eq!(
            db.source_read_historical_file(&ai, &ai.binding, &f.object)
                .unwrap_err()
                .code,
            ErrorCode::ObjectWithdrawn
        );
        assert_eq!(
            db.source_file_plan(
                &ai,
                &ai.binding,
                &crate::source_service::SourceReadTarget {
                    object: f.object.clone(),
                    revision: Some(hash.clone()),
                    file_version: Some(1),
                    record_version: None,
                }
            )
            .unwrap_err()
            .code,
            ErrorCode::ObjectWithdrawn
        );
    }
    assert_eq!(
        registered_version(&db.conn, &f.object, &version, 1)
            .unwrap()
            .0,
        hash
    );
    let mut excluded = f.request.clone();
    excluded.scope_grant.project_ids.clear();
    assert_eq!(
        db.source_read_historical_file(&excluded, &excluded.binding, &f.object)
            .unwrap_err()
            .code,
        ErrorCode::ScopeDenied
    );
    assert!(db
        .internal_reference_resolve(InternalReferenceResolveInput {
            kind: "document".into(),
            id
        })
        .unwrap_err()
        .to_string()
        .contains("OBJECT_WITHDRAWN"));
    assert!(db
        .file_native_write_locks(id)
        .unwrap_err()
        .to_string()
        .contains("withdrawn")); // Reject even a no-change GUI write.
    drop(db);
    let mut db = open_db(&f);
    assert!(db
        .document_update_meta(DocumentUpdateMetaInput {
            document_id: id,
            base_name: None,
            is_starred: None,
            tag_ids: None
        })
        .unwrap_err()
        .to_string()
        .contains("withdrawn"));
    f.request.request_id = "restore-visible".into();
    let restored = db
        .agent_file_creation_restore(
            &f.request,
            &f.request.binding,
            &RecordRestoreInput {
                creation_operation_id: f.creation.clone(),
                expected_withdrawal_revision: hidden.revision,
            },
        )
        .unwrap();
    assert!(!restored.withdrawn);
    assert_eq!(count(&db, "agent_visible_files"), 1);
    assert_eq!(
        fs::read(db.document_record(id).unwrap().managed_path).unwrap(),
        b"Before bytes\r\n"
    );
    assert_eq!(count(&db, "document_versions"), 1);
    assert_eq!(restored.object.id, f.object.id);
    f.request.request_id = "restore-repeat".into();
    assert_eq!(
        db.agent_file_creation_restore(
            &f.request,
            &f.request.binding,
            &RecordRestoreInput {
                creation_operation_id: f.creation.clone(),
                expected_withdrawal_revision: hidden.revision
            }
        )
        .unwrap()
        .operation_id,
        restored.operation_id
    );
}
#[test]
fn file_creation_withdraw_rejects_metadata_external_bytes_and_incoming_references() {
    for reason in ["metadata", "external", "edge", "legacy"] {
        let f = fixture();
        let mut db = open_db(&f);
        let id = file_id(&f.object).unwrap();
        let current = db.document_record(id).unwrap();
        match reason {
            "metadata" => {
                db.document_update_meta(DocumentUpdateMetaInput {
                    document_id: id,
                    base_name: None,
                    is_starred: Some(true),
                    tag_ids: None,
                })
                .unwrap();
            }
            "external" => fs::write(current.managed_path, b"External bytes").unwrap(),
            "edge" => {
                db.conn.execute("INSERT INTO content_reference_edges(source_object_key,target_object_key,relation) VALUES ('consumer',?1,'derived_from')",[f.object.key().unwrap()]).unwrap();
            }
            _ => {
                db.todo_create(TodoCreateInput {
                    scope: TodoScope::Project,
                    project_id: current.project_id,
                    content: format!("[[document:{id}|File result]]"),
                    priority: "normal".into(),
                    due_date: None,
                    tag_ids: vec![],
                })
                .unwrap();
            }
        }
        let watermark = db.committed_change_watermark().unwrap();
        let error = db
            .agent_file_creation_withdraw(&f.request, &f.request.binding, &withdraw(&f))
            .unwrap_err();
        assert_eq!(
            error.code,
            if reason == "external" {
                ErrorCode::FileChangedUnregistered
            } else {
                ErrorCode::UndoConflict
            }
        );
        assert_eq!(count(&db, "agent_object_withdrawals"), 0);
        assert_eq!(db.committed_change_watermark().unwrap(), watermark);
        require_file_visible(&db.conn, id).unwrap();
    }
}
#[test]
fn file_undo_original_authority_survives_real_session_deletion() {
    let f = fixture();
    let original = modify(&f);
    let db = open_db(&f);
    db.agent_run_settle(
        &f.request,
        &f.request.binding,
        &f.run,
        &RunSettlement {
            state: RunState::Interrupted,
            runtime_settled: false,
            projection: None,
            usage: None,
            error_code: None,
        },
    )
    .unwrap();
    assert!(db
        .agent_session_delete(&f.request, &f.request.binding, &f.session)
        .unwrap());
    assert_eq!(count(&db, "agent_runs"), 0);
    drop(db);
    let result =
        crate::agent::file_undo::undo_file(&f.store, &f.request, &undo_input(&original)).unwrap();
    assert_eq!(result.after_version_number, 3);
    let db = open_db(&f);
    assert_eq!(
        fs::read(
            db.document_record(file_id(&f.object).unwrap())
                .unwrap()
                .managed_path
        )
        .unwrap(),
        b"Before bytes\r\n"
    );
}
#[test]
fn file_undo_receipt_failure_rolls_back_original_state_sql_and_managed_bytes() {
    let f = fixture();
    let original = modify(&f);
    let db = open_db(&f);
    let current = db.document_record(file_id(&f.object).unwrap()).unwrap();
    let bytes = fs::read(&current.managed_path).unwrap();
    let watermark = db.committed_change_watermark().unwrap();
    let versions = count(&db, "document_versions");
    db.conn.execute_batch("CREATE TRIGGER reject_file_undo_receipt BEFORE UPDATE OF operation_id ON agent_operation_receipts WHEN NEW.request_id LIKE 'fileundo:%' BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END;").unwrap();
    drop(db);
    assert_eq!(
        crate::agent::file_undo::undo_file(&f.store, &f.request, &undo_input(&original))
            .unwrap_err()
            .code,
        ErrorCode::IoFailed
    );
    let db = open_db(&f);
    assert_eq!(count(&db, "document_versions"), versions);
    assert_eq!(db.committed_change_watermark().unwrap(), watermark);
    assert_eq!(fs::read(&current.managed_path).unwrap(), bytes);
    assert_eq!(
        db.agent_operation_get(&f.request, &f.request.binding, &original.operation_id)
            .unwrap()
            .undo_state,
        "available"
    );
}

#[test]
fn workspace_file_group_undo_reads_actual_committed_chain() {
    let f = fixture_scope(true);
    let first = modify(&f);
    let last = modify_text(&f, "Agent after", "Second result");
    let result = crate::agent::file_undo::undo_file_group(&f.store, &f.request, &batch(&f, &[&first, &last])).unwrap();
    assert_eq!((result.before_version_number, result.after_version_number), (3, 4));
    let db = open_db(&f);
    let file = db.document_record(file_id(&f.object).unwrap()).unwrap();
    assert_eq!(file.project_id, None);
    assert_eq!(fs::read(file.managed_path).unwrap(), b"Before bytes\r\n");
}

#[test]
fn file_visibility_waits_for_lease_before_workspace_admission() {
    use std::sync::mpsc;
    use std::time::Duration;
    for mode in 0..3 {
        let restoring = mode == 1;
        let mut f = fixture(); let db = open_db(&f);
        let expected = if restoring {
            Some(db.agent_file_creation_withdraw(&f.request, &f.request.binding, &withdraw(&f)).unwrap().revision)
        } else { None };
        let project = match f.object.scope { Scope::Project { project_id } => project_id, _ => unreachable!() };
        let pending_path = std::path::PathBuf::from(db.project_record(project).unwrap().root_path).join("pending.md");
        fs::write(&pending_path, b"initial").unwrap();
        let pending_object = db.project_file_register(&f.request.binding.workspace_id, project, "pending.md").unwrap().object;
        let opened = db.file_working_begin_session(&f.request, &f.request.binding, &pending_object).unwrap();
        // Fail only the final journal-clear statement, retaining a real committed
        // working journal without replacing the production recovery machinery.
        db.conn.execute_batch("CREATE TEMP TRIGGER retain_working_journal BEFORE UPDATE OF journal ON file_working_contents WHEN OLD.journal IS NOT NULL AND NEW.journal IS NULL BEGIN SELECT RAISE(ABORT, 'retain journal for interleave'); END;").unwrap();
        let mut save_request = f.request.clone(); save_request.request_id = "pending-journal".into();
        let pending_session = crate::file_working::WorkingSession { object: pending_object.clone(), session_id: opened.session_id };
        assert!(db.file_working_save(&save_request, &f.request.binding, &pending_session,
            opened.status.revision, &opened.status.content_hash, &"pending-journal", b"saved", 0).is_err());
        db.conn.execute_batch("DROP TRIGGER retain_working_journal").unwrap();
        let before_visible = count(&db, "agent_visible_files");
        f.request.request_id = "visibility-after-close".into();
        let project_lease = db.file_project_lock(project, false).unwrap();
        let file_lease = db.file_version_lock(file_id(&pending_object).unwrap()).unwrap();
        let fence = f.store.fence.clone();
        let store = Store { paths: f.store.paths.clone(), binding: f.store.binding.clone(), fence: fence.clone(), published: AtomicUsize::new(0) };
        let request = f.request.clone(); let creation = f.creation.clone(); let run = f.run.clone();
        let (attempt_tx, attempt_rx) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            file_versions::FILE_LEASE_ATTEMPT.with(|hook| *hook.borrow_mut() = Some(attempt_tx));
            if mode == 2 {
                store.gui_commit_host(&request.binding).unwrap().database().unwrap()
                    .agent_creation_batch_withdraw(&request, &request.binding, &OperationUndoBatchInput {
                        run_id: run, operation_ids: vec![creation],
                    }).map(|_| ())
            } else if let Some(revision) = expected {
                crate::agent::file_outputs::restore_created_file(&store, &request, &RecordRestoreInput {
                    creation_operation_id: creation, expected_withdrawal_revision: revision,
                }).map(|_| ())
            } else {
                crate::agent::file_outputs::withdraw_created_file(&store, &request, &RecordWithdrawalInput { creation_operation_id: creation }).map(|_| ())
            }
        });
        attempt_rx.recv_timeout(Duration::from_secs(3)).unwrap();
        let (closed_tx, closed_rx) = mpsc::channel(); let closing_fence = fence.clone();
        let closer = std::thread::spawn(move || { closing_fence.invalidate(); closed_tx.send(()).unwrap(); });
        let closed_without_lease = closed_rx.recv_timeout(Duration::from_secs(1)).is_ok();
        drop(file_lease); drop(project_lease);
        let result = worker.join().unwrap(); closer.join().unwrap();
        assert!(closed_without_lease, "visibility held the fence while waiting for recovery's File lease");
        assert!(result.is_err());
        assert_eq!(count(&db, "agent_visible_files"), before_visible);
        let retained: bool = db.conn.query_row("SELECT journal IS NOT NULL FROM file_working_contents WHERE document_id=?1", [file_id(&pending_object).unwrap()], |r|r.get(0)).unwrap();
        assert!(retained, "closed Workspace must not run journal cleanup");
    }
}

#[test]
fn creation_batch_retains_conflicting_file_even_when_live_baseline_is_unchanged() {
    let f = fixture(); let db = open_db(&f); let id = file_id(&f.object).unwrap();
    db.file_working_begin_session(&f.request, &f.request.binding, &f.object).unwrap();
    let document = db.document_record(id).unwrap();
    let old: String = db.conn.query_row("SELECT state FROM file_working_contents WHERE document_id=?1", [id], |r|r.get(0)).unwrap();
    let old: Value = serde_json::from_str(&old).unwrap(); let mut new = old.clone();
    let nonce = file_versions::token();
    let staged = Path::new(&document.history_dir_path).join(format!("working-new-{nonce}"));
    let backup = Path::new(&document.history_dir_path).join(format!("working-old-{nonce}"));
    fs::write(&staged, b"prepared content").unwrap();
    // Foreign backup collision prevents automatic rollback despite unchanged live bytes.
    fs::write(&backup, b"foreign collision").unwrap();
    new["revision"] = json!(old["revision"].as_i64().unwrap() + 1);
    new["hash"] = json!(file_versions::checksum(&staged).unwrap());
    new["identity"] = serde_json::to_value(file_versions::path_identity(&staged).unwrap()).unwrap();
    new["pending"] = json!(true);
    let journal = json!({"object":f.object,"target":db.encode_path_ref(Path::new(&document.managed_path)),
        "staged":db.encode_path_ref(&staged),"backup":db.encode_path_ref(&backup),"old":old,"new":new});
    db.conn.execute("UPDATE file_working_contents SET journal=?1 WHERE document_id=?2", params![journal.to_string(),id]).unwrap();
    let before = count(&db, "agent_visible_files");
    let result = db.agent_creation_batch_withdraw(&f.request, &f.request.binding, &OperationUndoBatchInput {
        run_id: f.run.clone(), operation_ids: vec![f.creation.clone()],
    }).unwrap();
    assert_eq!(result.len(), 1);
    assert!(matches!(result[0].outcome, OperationUndoBatchOutcome::Failed { .. }));
    assert_eq!(count(&db, "agent_visible_files"), before);
    assert_eq!(fs::read(&document.managed_path).unwrap(), b"Before bytes\r\n");
    assert_eq!(fs::read(&backup).unwrap(), b"foreign collision");
    assert!(staged.exists());
}
