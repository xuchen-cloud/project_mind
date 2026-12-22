//! Persistent connection File writes through the real Workspace database and managed bytes.
use std::{fs, sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, Arc, Mutex}};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{connection_store::ConnectionStore, dispatch, protocol::CallInput};
use crate::{
    agent::{access::{Caller, RequestContext, ScopeGrant}, connections::ConnectionCreateInput, errors::{AgentError, AgentResult, ErrorCode}, models::{ObjectRef, Scope, WorkspaceBinding}, tools::BoundReadContextStore},
    committed_changes::{CommittedChangePublisher, CommittedChanges},
    db::Database,
    file_version_service::{BoundFileCommitStore, FileBytesReader, FileCommitHost, FileHashSnapshot, FileVersionService, FilesystemFileReader},
    models::ProjectCreateInput,
    record_document_service::{BoundRecordStore, DocumentUtility},
    record_documents::RecordTarget,
    source_service::{BoundSourceStore, SourcePolicyUpdate, SourceUtility},
    workspace::{create_workspace, WorkspacePaths},
    workspace_commit_fence::WorkspaceCommitFence,
};
const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const GRANT: &str = "0123456789abcdef0123456789abcdef";
const READ_ONLY: &str = "11111111111111111111111111111111";
const OTHER: &str = "22222222222222222222222222222222";

struct Store {
    binding: Mutex<WorkspaceBinding>,
    db: Mutex<Database>,
    paths: WorkspacePaths,
    fence: Arc<WorkspaceCommitFence>,
    published: AtomicUsize,
}
impl CommittedChangePublisher for Store {
    fn publish_committed(&self, _: CommittedChanges) { self.published.fetch_add(1, Ordering::SeqCst); }
}
impl BoundReadContextStore for Store {
    fn with_current_context<T>(&self, action: impl FnOnce(&WorkspaceBinding, &Database, &str) -> AgentResult<T>) -> AgentResult<T> {
        let binding = self.binding.lock().unwrap();
        let db = self.db.lock().unwrap();
        action(&binding, &db, "File Bridge Fixture")
    }
}
impl BoundSourceStore for Store {
    fn with_current<T>(&self, action: impl FnOnce(&WorkspaceBinding, &Database) -> AgentResult<T>) -> AgentResult<T> {
        self.with_current_context(|binding, db, _| action(binding, db))
    }
}
impl BoundRecordStore for Store {
    async fn flush_editors(&self, _: &WorkspaceBinding, _: &RecordTarget) -> AgentResult<()> { Ok(()) }
    async fn submission_lock(&self, _: &WorkspaceBinding, _: &RecordTarget) -> AgentResult<Option<tokio::sync::OwnedMutexGuard<()>>> { Ok(None) }
    fn with_current<T>(&self, action: impl FnOnce(&WorkspaceBinding, &Database) -> AgentResult<T>) -> AgentResult<T> {
        BoundSourceStore::with_current(self, action)
    }
}
impl BoundFileCommitStore for Store {
    fn gui_commit_host(&self, binding: &WorkspaceBinding) -> AgentResult<FileCommitHost> {
        if *self.binding.lock().unwrap() != *binding {
            return Err(AgentError::new(ErrorCode::WorkspaceChanged, "Workspace changed"));
        }
        Ok(FileCommitHost::for_test(binding.clone(), self.paths.clone(), None, self.fence.clone()))
    }
}
struct Unused;
impl DocumentUtility for Unused {
    async fn request(&self, _: &str, _: &str, _: Value) -> AgentResult<Value> { panic!("File writes do not invoke the document worker") }
}
impl SourceUtility for Unused {
    async fn request(&self, _: &str, _: &str, _: &str, _: &[u8]) -> AgentResult<Value> { panic!("File writes do not extract sources") }
}
struct Fixture {
    _root: tempfile::TempDir,
    store: Store,
    enabled: Arc<AtomicBool>,
    binding: WorkspaceBinding,
    project_id: i64,
}
impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let root_path = root.path().canonicalize().unwrap();
        let (metadata, paths) = create_workspace(&root_path, "password").unwrap();
        let mut db = Database::open(&paths.db_path, &root_path, None).unwrap();
        db.bind_native_workspace(&metadata.workspace_id).unwrap();
        let project = db.project_create(ProjectCreateInput { name: "Granted".into(), summary: None, status: None }).unwrap();
        let binding = WorkspaceBinding { workspace_id: metadata.workspace_id, generation: "open-1".into() };
        for (id, writes) in [
            (GRANT, vec!["content.create", "file.update", "file.restore", "operation.undo"]),
            (READ_ONLY, vec![]),
            (OTHER, vec!["content.create", "file.update", "file.restore", "operation.undo"]),
        ] {
            db.agent_connection_create(&binding, &ConnectionCreateInput {
                all_projects: false,
                client_label: id.into(), workspace_content: false, project_ids: vec![project.id],
                write_operations: writes.into_iter().map(str::to_owned).collect(),
            }, id, TOKEN).unwrap();
        }
        Self { _root: root, store: Store { binding: Mutex::new(binding.clone()), db: Mutex::new(db), paths, fence: Arc::new(WorkspaceCommitFence::new()), published: AtomicUsize::new(0) }, enabled: Arc::new(AtomicBool::new(true)), binding, project_id: project.id }
    }
    async fn call(&self, grant: &str, id: &str, method: &str, params: Value) -> AgentResult<Value> {
        dispatch::execute(&self.store, &self.enabled, TOKEN, CallInput {
            instance_id: "file-fixture".into(), grant_id: grant.into(), request_id: id.into(),
            binding: self.binding.clone(), method: method.into(), params,
        }, &Unused, &Unused).await
    }
    fn create_input(&self, id: &str, text: &str) -> Value {
        json!({"requestId":id,"input":{"projectId":self.project_id,"safeName":"notes.txt","utf8Content":text}})
    }
    async fn create(&self, id: &str, text: &str) -> Value {
        self.call(GRANT, id, "file.create", self.create_input(id, text)).await.unwrap()
    }
    async fn versions(&self, object: &ObjectRef) -> Value {
        self.call(GRANT, "versions", "file.versions.list", json!({"object":object})).await.unwrap()
    }
    fn bytes(&self, commit: &Value) -> Vec<u8> {
        let receipt = serde_json::from_value(commit["result"]["receipt"].clone()).unwrap();
        let path = self.store.db.lock().unwrap().file_version_committed_path(&receipt).unwrap().unwrap();
        fs::read(path).unwrap()
    }
}
fn mutation(id: &str, input: Value) -> Value { json!({"requestId":id,"input":input}) }
fn object(result: &Value) -> ObjectRef { serde_json::from_value(result["result"]["object"].clone()).unwrap() }

#[tokio::test]
async fn create_patch_restore_and_undo_commit_real_versions() {
    let f = Fixture::new();
    let input = f.create_input("create", "alpha\n");
    let created = f.call(GRANT, "create", "file.create", input.clone()).await.unwrap();
    let file = object(&created);
    let count = f.store.published.load(Ordering::SeqCst);
    assert_eq!(f.call(GRANT, "create", "file.create", input).await.unwrap(), created);
    assert_eq!(f.store.published.load(Ordering::SeqCst), count);
    assert_eq!(f.call(GRANT, "create", "file.create", f.create_input("create", "changed")).await.unwrap_err().code, ErrorCode::IdempotencyConflict);
    let first = f.versions(&file).await;
    let patch = mutation("patch", json!({"object":file,"expectedVersionNumber":first["currentVersionNumber"],"expectedContentHash":first["currentContentHash"],"appendText":"beta\n"}));
    let patched = f.call(GRANT, "patch", "file.patch", patch.clone()).await.unwrap();
    assert_eq!(f.bytes(&patched), b"alpha\nbeta\n");
    assert_eq!(f.call(GRANT, "patch", "file.patch", patch).await.unwrap(), patched);
    let second = f.versions(&file).await;
    let historical = first["versions"].as_array().unwrap().iter().find(|v| v["versionNumber"] == 1).unwrap()["id"].clone();
    let restore = mutation("restore", json!({"object":file,"versionId":historical,"expectedVersionNumber":second["currentVersionNumber"],"expectedContentHash":second["currentContentHash"]}));
    let restored = f.call(GRANT, "restore", "file.version.restore", restore).await.unwrap();
    assert_eq!(f.bytes(&restored), b"alpha\n");
    let undo = f.call(GRANT, "undo-restore", "operation.undo", mutation("undo-restore", json!({"operationId":restored["operation"]["operationId"],"expectedHeadRevision":restored["result"]["receipt"]["versionNumber"]}))).await.unwrap();
    assert!(undo["operation"]["operationId"].is_string());
    let after = f.versions(&file).await;
    assert!(after["currentVersionNumber"].as_u64().unwrap() > restored["result"]["receipt"]["versionNumber"].as_u64().unwrap());
    let read = f.call(GRANT, "read-after-undo", "file.source.read", json!({"object":file,"versionNumber":after["currentVersionNumber"],"expectedContentHash":after["currentContentHash"],"budgetChars":1000})).await.unwrap();
    assert!(read.to_string().contains("beta"));
}

#[tokio::test]
async fn creation_withdrawal_and_restoration_preserve_file_identity_and_bytes() {
    let f = Fixture::new();
    let created = f.create("created", "kept bytes").await;
    let file = object(&created);
    let operation = created["operation"]["operationId"].as_str().unwrap();
    let before = f.versions(&file).await;
    let withdrawn = f.call(GRANT, "withdraw", "operation.undo", mutation("withdraw", json!({"operationId":operation,"expectedHeadRevision":before["currentVersionNumber"]}))).await.unwrap();
    assert_eq!(withdrawn["result"]["withdrawn"], true);
    assert_eq!(f.call(GRANT, "hidden", "file.versions.list", json!({"object":file})).await.unwrap_err().code, ErrorCode::ObjectWithdrawn);
    assert_eq!(f.call(GRANT, "receipt", "operation.get", json!({"operationId":operation})).await.unwrap()["operationId"], operation);
    let restored = f.call(GRANT, "restore-created", "operation.restore_created", mutation("restore-created", json!({"creationOperationId":operation,"expectedWithdrawalRevision":withdrawn["result"]["revision"]}))).await.unwrap();
    assert_eq!(restored["result"]["object"], json!(file));
    let after = f.versions(&file).await;
    assert_eq!(after["currentContentHash"], before["currentContentHash"]);
}

#[tokio::test]
async fn binary_upload_commits_exact_bytes_and_replays() {
    let f = Fixture::new();
    let created = f.create("upload-create", "old").await;
    let file = object(&created);
    let baseline = f.versions(&file).await;
    let bytes = b"\0binary\xff\xfe\n";
    let hash = format!("sha256:{:x}", Sha256::digest(bytes));
    let begin = f.call(GRANT, "upload-begin", "file.content.begin", mutation("upload-begin", json!({"object":file,"expectedVersionNumber":baseline["currentVersionNumber"],"expectedContentHash":baseline["currentContentHash"],"length":bytes.len(),"contentHash":hash}))).await.unwrap();
    let stage = begin["stagedContentId"].as_str().unwrap();
    f.call(GRANT, "upload-chunk", "file.content.chunk", mutation("upload-chunk", json!({"stagedContentId":stage,"offset":0,"dataBase64":STANDARD.encode(bytes)}))).await.unwrap();
    let complete = f.call(GRANT, "upload-complete", "file.content.complete", mutation("upload-complete", json!({"stagedContentId":stage}))).await.unwrap();
    assert_eq!(complete["ready"], true);
    let update = mutation("upload-update", json!({"object":file,"expectedVersionNumber":baseline["currentVersionNumber"],"expectedContentHash":baseline["currentContentHash"],"stagedContentId":stage}));
    let committed = f.call(GRANT, "upload-update", "file.update", update.clone()).await.unwrap();
    assert_eq!(f.bytes(&committed), bytes);
    assert_eq!(f.versions(&file).await["currentContentHash"], hash);
    assert_eq!(f.call(GRANT, "upload-update", "file.update", update).await.unwrap(), committed);
}

#[tokio::test]
async fn read_only_foreign_caller_and_stale_baseline_are_rejected() {
    let f = Fixture::new();
    assert_eq!(f.call(READ_ONLY, "readonly", "file.create", f.create_input("readonly", "x")).await.unwrap_err().code, ErrorCode::ScopeDenied);
    let created = f.create("authorized", "old").await;
    let file = object(&created);
    let baseline = f.versions(&file).await;
    let patch = mutation("foreign", json!({"object":file,"expectedVersionNumber":baseline["currentVersionNumber"],"expectedContentHash":baseline["currentContentHash"],"appendText":"new"}));
    assert_eq!(f.call(READ_ONLY, "foreign", "file.patch", patch.clone()).await.unwrap_err().code, ErrorCode::ScopeDenied);
    assert_eq!(f.call(OTHER, "foreign-undo", "operation.undo", mutation("foreign-undo", json!({"operationId":created["operation"]["operationId"],"expectedHeadRevision":1}))).await.unwrap_err().code, ErrorCode::ScopeDenied);
    let mut own_patch = patch; own_patch["requestId"] = json!("own");
    f.call(GRANT, "own", "file.patch", own_patch).await.unwrap();
    let stale = mutation("stale", json!({"object":file,"expectedVersionNumber":baseline["currentVersionNumber"],"expectedContentHash":baseline["currentContentHash"],"appendText":"stale"}));
    assert_eq!(f.call(GRANT, "stale", "file.patch", stale).await.unwrap_err().code, ErrorCode::RevisionConflict);
}

#[tokio::test]
async fn revocation_or_disable_during_file_capture_prevents_commit() {
    struct ChangeAuthority<'a> { fixture: &'a Fixture, revoke: bool }
    impl FileBytesReader for ChangeAuthority<'_> {
        fn capture(&self, path: &std::path::Path) -> AgentResult<FileHashSnapshot> {
            FilesystemFileReader.capture(path)
        }
        fn capture_update(&self, plan: &crate::source_file_snapshot::FileReadPlan) -> AgentResult<crate::source_file_snapshot::FileByteSnapshot> {
            let snapshot = crate::source_file_snapshot::capture_file_update(plan)?;
            if self.revoke {
                self.fixture.store.db.lock().unwrap().agent_connection_revoke(&self.fixture.binding, GRANT)?;
            } else {
                self.fixture.enabled.store(false, Ordering::Release);
            }
            Ok(snapshot)
        }
    }
    for revoke in [true, false] {
        let f = Fixture::new();
        let created = f.create("create", "original").await;
        let file = object(&created);
        let before = f.versions(&file).await;
        let patch = serde_json::from_value(json!({"object":file,"expectedVersionNumber":before["currentVersionNumber"],"expectedContentHash":before["currentContentHash"],"appendText":"new"})).unwrap();
        let input = CallInput {
            instance_id: "file-fixture".into(), grant_id: GRANT.into(), request_id: "paused-patch".into(),
            binding: f.binding.clone(), method: "file.patch".into(), params: Value::Null,
        };
        let connection = ConnectionStore { inner: &f.store, enabled: &f.enabled, token: TOKEN, input: &input };
        let request = connection.with_authenticated(|_, _, _, request| Ok(request)).unwrap();
        let result = FileVersionService::new(&connection, &ChangeAuthority { fixture: &f, revoke }).patch_text(&request, &patch);
        assert_eq!(result.unwrap_err().code, if revoke { ErrorCode::ScopeDenied } else { ErrorCode::RuntimeUnavailable });
        // Inspect through the trusted fixture DB: revoked clients cannot read the head.
        let absent = crate::db::file_versions::CommittedVersion {
            document_id: file.id.parse().unwrap(), version_number: 2,
            content_hash: String::new(), no_change: false,
        };
        assert!(f.store.db.lock().unwrap().file_version_committed_path(&absent).unwrap().is_none());
        assert_eq!(f.store.published.load(Ordering::SeqCst), 1);
    }
}

#[tokio::test]
async fn file_patch_authorizes_before_missing_target_diagnostics() {
    const FOREIGN: &str = "44444444444444444444444444444444";
    let f = Fixture::new();
    let foreign_project = {
        let db = f.store.db.lock().unwrap();
        let project = db.project_create(ProjectCreateInput {
            name: "Foreign patch target".into(), summary: None, status: None,
        }).unwrap();
        db.agent_connection_create(&f.binding, &ConnectionCreateInput {
            all_projects: false, client_label: "Foreign writer".into(),
            workspace_content: false, project_ids: vec![project.id],
            write_operations: vec!["content.create".into()],
        }, FOREIGN, TOKEN).unwrap();
        project.id
    };
    let created = f.call(FOREIGN, "foreign-create", "file.create", mutation("foreign-create", json!({
        "projectId":foreign_project,"safeName":"private.txt","utf8Content":"private bytes",
    }))).await.unwrap();
    let foreign = object(&created);
    let missing = ObjectRef { id: "999999999".into(), ..foreign.clone() };
    let authorized_missing = ObjectRef {
        scope: Scope::Project { project_id: f.project_id }, ..missing.clone()
    };
    let forged_owner = ObjectRef {
        scope: authorized_missing.scope.clone(), ..foreign.clone()
    };
    // A probe needs only a syntactically valid baseline, never the target's real hash.
    let patch = |id: &str, target: &ObjectRef| mutation(id, json!({
        "object":target,"expectedVersionNumber":1,
        "expectedContentHash":format!("sha256:{}", "0".repeat(64)),"appendText":"probe",
    }));
    let mut results = Vec::new();
    for (id, grant, target) in [
        ("foreign-existing", GRANT, &foreign),
        ("foreign-missing", GRANT, &missing),
        ("forged-owner", GRANT, &forged_owner),
        ("authorized-missing", GRANT, &authorized_missing),
        ("readonly-missing", READ_ONLY, &authorized_missing),
    ] {
        results.push((id, f.call(grant, id, "file.patch", patch(id, target)).await.unwrap_err().code));
    }
    f.store.binding.lock().unwrap().generation = "reopened".into();
    results.push(("stale-binding", f.call(GRANT, "stale-binding", "file.patch", patch("stale-binding", &missing)).await.unwrap_err().code));
    *f.store.binding.lock().unwrap() = f.binding.clone();
    results.push(("invalid-request", f.call(GRANT, "", "file.patch", patch("", &missing)).await.unwrap_err().code));
    assert_eq!(results, vec![
        ("foreign-existing", ErrorCode::ScopeDenied),
        ("foreign-missing", ErrorCode::ScopeDenied),
        ("forged-owner", ErrorCode::ScopeDenied),
        ("authorized-missing", ErrorCode::NotFound),
        ("readonly-missing", ErrorCode::ScopeDenied),
        ("stale-binding", ErrorCode::WorkspaceChanged),
        ("invalid-request", ErrorCode::InvalidArgument),
    ]);
    let versions = f.call(FOREIGN, "foreign-versions", "file.versions.list", json!({"object":foreign})).await.unwrap();
    assert_eq!(versions["currentVersionNumber"], 1);
}

#[tokio::test]
async fn cross_project_and_excluded_file_cannot_be_mutated() {
    let f = Fixture::new();
    let second = f.store.db.lock().unwrap().project_create(ProjectCreateInput {
        name: "Ungranted".into(), summary: None, status: None,
    }).unwrap();
    let forbidden = mutation("other-project", json!({"projectId":second.id,"safeName":"forbidden.txt","utf8Content":"x"}));
    assert_eq!(f.call(GRANT, "other-project", "file.create", forbidden).await.unwrap_err().code, ErrorCode::ScopeDenied);

    let created = f.create("to-exclude", "old").await;
    let file = object(&created);
    let baseline = f.versions(&file).await;
    let gui = RequestContext {
        binding: f.binding.clone(), caller: Caller::Gui, request_id: "exclude".into(),
        scope_grant: ScopeGrant {
            object_keys: None,
            workspace_id: f.binding.workspace_id.clone(), workspace_content: false,
            project_ids: vec![f.project_id], operations: vec!["settings.write".into(), "source.read".into()],
        },
    };
    assert!(matches!(file.scope, Scope::Project { .. }));
    f.store.db.lock().unwrap().source_policy_update(&gui, &f.binding, &SourcePolicyUpdate {
        object: file.clone(), expected_revision: 0, excluded: true,
    }).unwrap();
    let patch = mutation("excluded", json!({"object":file,"expectedVersionNumber":baseline["currentVersionNumber"],"expectedContentHash":baseline["currentContentHash"],"appendText":"new"}));
    assert_eq!(f.call(GRANT, "excluded", "file.patch", patch).await.unwrap_err().code, ErrorCode::ScopeDenied);
}

#[tokio::test]
async fn upload_staging_stops_after_withdrawal_or_source_exclusion() {
    for withdraw in [true, false] {
        let f = Fixture::new();
        let created = f.create("create", "old").await;
        let file = object(&created);
        let baseline = f.versions(&file).await;
        let bytes = b"replacement";
        let hash = format!("sha256:{:x}", Sha256::digest(bytes));
        let begin = f.call(GRANT, "begin", "file.content.begin", mutation("begin", json!({
            "object":file,"expectedVersionNumber":baseline["currentVersionNumber"],
            "expectedContentHash":baseline["currentContentHash"],"length":bytes.len(),"contentHash":hash,
        }))).await.unwrap();
        let stage = begin["stagedContentId"].as_str().unwrap();
        let expected = if withdraw {
            f.call(GRANT, "withdraw", "operation.undo", mutation("withdraw", json!({
                "operationId":created["operation"]["operationId"],
                "expectedHeadRevision":baseline["currentVersionNumber"],
            }))).await.unwrap();
            ErrorCode::ObjectWithdrawn
        } else {
            let gui = RequestContext {
                binding: f.binding.clone(), caller: Caller::Gui, request_id: "exclude".into(),
                scope_grant: ScopeGrant {
                    object_keys: None,
                    workspace_id: f.binding.workspace_id.clone(), workspace_content: false,
                    project_ids: vec![f.project_id], operations: vec!["settings.write".into(), "source.read".into()],
                },
            };
            let project = ObjectRef {
                workspace_id: f.binding.workspace_id.clone(),
                scope: Scope::Project { project_id: f.project_id },
                kind: crate::agent::models::ObjectKind::Project,
                id: f.project_id.to_string(),
            };
            f.store.db.lock().unwrap().source_policy_update(&gui, &f.binding, &SourcePolicyUpdate {
                object: project, expected_revision: 0, excluded: true,
            }).unwrap();
            ErrorCode::ScopeDenied
        };
        assert_eq!(f.call(GRANT, "chunk", "file.content.chunk", mutation("chunk", json!({
            "stagedContentId":stage,"offset":0,"dataBase64":STANDARD.encode(bytes),
        }))).await.unwrap_err().code, expected);
        assert_eq!(f.call(GRANT, "complete", "file.content.complete", mutation("complete", json!({
            "stagedContentId":stage,
        }))).await.unwrap_err().code, expected);
        let absent = crate::db::file_versions::CommittedVersion {
            document_id: file.id.parse().unwrap(), version_number: 2,
            content_hash: String::new(), no_change: false,
        };
        assert!(f.store.db.lock().unwrap().file_version_committed_path(&absent).unwrap().is_none());
    }
}

#[test]
fn workspace_cli_process_fixture() {
    let Ok(raw) = std::env::var("MIND_WORKSPACE_CLI_TEST_ARGS") else { return; };
    let args: Vec<String> = serde_json::from_str(&raw).unwrap();
    let result = super::cli::run(&args);
    println!("MIND_CLI_RESULT:{}", json!({"code":result.exit_code,"stdout":result.stdout,"stderr":result.stderr}));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workspace_cli_creates_lists_replaces_versions_and_references_real_native_file() {
    use super::transport::{BridgeCallFuture, BridgeHandler};
    const WORKSPACE: &str = "33333333333333333333333333333333";
    struct Handler(Arc<Fixture>);
    impl BridgeHandler for Handler {
        fn connect(&self, token: &str, input: super::protocol::ConnectInput) -> AgentResult<WorkspaceBinding> {
            self.0.store.db.lock().unwrap().agent_connection_authenticate(&self.0.binding, &input.grant_id, token, &input.request_id)?;
            Ok(self.0.binding.clone())
        }
        fn call<'a>(&'a self, token: &'a str, input: CallInput) -> BridgeCallFuture<'a> {
            Box::pin(async move { dispatch::execute(&self.0.store, &self.0.enabled, token, input, &Unused, &Unused).await })
        }
    }
    let f = Arc::new(Fixture::new());
    f.store.db.lock().unwrap().agent_connection_create(&f.binding, &ConnectionCreateInput {
        all_projects: false, client_label: "Workspace CLI".into(), workspace_content: true,
        project_ids: vec![], write_operations: vec!["content.create".into(), "file.update".into(), "file.restore".into(), "operation.undo".into()],
    }, WORKSPACE, TOKEN).unwrap();
    let discovery = f._root.path().join("cli-discovery.json");
    let _running = super::transport::start(Arc::new(Handler(f.clone())), discovery.clone()).await.unwrap();
    let workspace = f._root.path().canonicalize().unwrap();
    let run = |words: Vec<String>, grant: &str| {
        let mut args = words;
        args.extend(["--workspace".into(), workspace.to_string_lossy().into(), "--connection".into(), grant.into(), "--json".into()]);
        let discovery = discovery.clone();
        async move {
            tokio::task::spawn_blocking(move || {
                let output = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", "agent::bridge::file_write_tests::workspace_cli_process_fixture", "--nocapture"])
                    .env("PROJECT_MIND_CLI_DISCOVERY", discovery).env("PROJECT_MIND_CLI_TOKEN", TOKEN)
                    .env("MIND_WORKSPACE_CLI_TEST_ARGS", serde_json::to_string(&args).unwrap()).output().unwrap();
                assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
                let stdout = String::from_utf8(output.stdout).unwrap();
                let result = stdout.lines().find_map(|line| line.strip_prefix("MIND_CLI_RESULT:")).expect(&stdout);
                serde_json::from_str::<Value>(result).unwrap()
            }).await.unwrap()
        }
    };
    let external = tempfile::tempdir().unwrap();
    let body = external.path().join("body.md");
    fs::write(&body, "Original CLI bytes\n").unwrap();
    let created = run(vec!["file".into(),"create".into(),"--workspace-scope".into(),"--name".into(),"cli.md".into(),"--body-file".into(),body.to_string_lossy().into(),"--request-id".into(),"cli-create".into()], WORKSPACE).await;
    assert_eq!(created["code"], 0, "{created}");
    let created: Value = serde_json::from_str(created["stdout"].as_str().unwrap()).unwrap();
    let object = created["data"]["result"]["object"].clone();
    assert_eq!(object["scope"], json!({"kind":"workspace"}));
    let list_input = external.path().join("list.json");
    fs::write(&list_input, serde_json::to_vec(&json!({"scope":{"kind":"workspace"}})).unwrap()).unwrap();
    let listed = run(vec!["file".into(),"list".into(),"--input-file".into(),list_input.to_string_lossy().into()], WORKSPACE).await;
    assert_eq!(listed["code"], 0, "{listed}");
    let list: Value = serde_json::from_str(listed["stdout"].as_str().unwrap()).unwrap();
    assert_eq!(list["data"]["items"][0]["object"], object);
    let replaced = external.path().join("replaced.md");
    fs::write(&replaced, "Replaced CLI bytes\n").unwrap();
    let updated = run(vec!["file".into(),"update".into(),"--workspace-scope".into(),"--id".into(),object["id"].as_str().unwrap().into(),"--expected-version".into(),"1".into(),"--expected-hash".into(),created["data"]["result"]["contentHash"].as_str().unwrap().into(),"--source-file".into(),replaced.to_string_lossy().into(),"--request-id".into(),"cli-update".into()], WORKSPACE).await;
    assert_eq!(updated["code"], 0, "{updated}");
    let input = external.path().join("versions.json");
    fs::write(&input, serde_json::to_vec(&json!({"object":object})).unwrap()).unwrap();
    let versions = run(vec!["file".into(),"versions".into(),"list".into(),"--input-file".into(),input.to_string_lossy().into()], WORKSPACE).await;
    assert_eq!(versions["code"], 0, "{versions}");
    let versions: Value = serde_json::from_str(versions["stdout"].as_str().unwrap()).unwrap();
    assert_eq!(versions["data"]["currentVersionNumber"], 2);
    assert_eq!(versions["data"]["versions"].as_array().unwrap().len(), 2);
    let references = run(vec!["reference".into(),"list".into(),"--kind".into(),"file".into(),"--id".into(),object["id"].as_str().unwrap().into(),"--direction".into(),"incoming".into(),"--workspace-scope".into()], WORKSPACE).await;
    assert_eq!(references["code"], 0, "{references}");
    let page = f.store.db.lock().unwrap().workspace_page_get().unwrap();
    let saved = &page.workspace_documents[0];
    assert_eq!(saved.project_id, None);
    assert!(std::path::Path::new(&saved.managed_path).starts_with(workspace.join("files")));
    assert_eq!(fs::read(&saved.managed_path).unwrap(), b"Replaced CLI bytes\n");
    let denied = run(vec!["file".into(),"list".into(),"--input-file".into(),list_input.to_string_lossy().into()], GRANT).await;
    assert_ne!(denied["code"], 0, "Project grant cannot read Workspace Files");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires PROJECT_MIND_TEST_CLI pointing to the freshly built mind executable; uses only isolated fixture credentials"]
async fn actual_cli_creates_chinese_binary_replays_identity_and_downloads_exact_bytes() {
    use super::transport::{BridgeCallFuture, BridgeHandler};
    struct Handler(Arc<Fixture>);
    impl BridgeHandler for Handler {
        fn connect(&self, token: &str, input: super::protocol::ConnectInput) -> AgentResult<WorkspaceBinding> {
            self.0.store.db.lock().unwrap().agent_connection_authenticate(&self.0.binding, &input.grant_id, token, &input.request_id)?;
            Ok(self.0.binding.clone())
        }
        fn call<'a>(&'a self, token: &'a str, input: CallInput) -> BridgeCallFuture<'a> {
            Box::pin(async move { dispatch::execute(&self.0.store, &self.0.enabled, token, input, &Unused, &Unused).await })
        }
    }
    let binary = std::path::PathBuf::from(std::env::var_os("PROJECT_MIND_TEST_CLI")
        .expect("PROJECT_MIND_TEST_CLI must point to the built mind executable"));
    assert!(binary.is_absolute() && binary.is_file());
    let f = Arc::new(Fixture::new());
    let discovery = f._root.path().join("actual-cli-discovery.json");
    let _running = super::transport::start(Arc::new(Handler(f.clone())), discovery.clone()).await.unwrap();
    let workspace = f._root.path().canonicalize().unwrap();
    let run = |mut args: Vec<String>| {
        args.extend(["--workspace".into(), workspace.to_string_lossy().into(), "--connection".into(), GRANT.into(), "--json".into()]);
        let binary = binary.clone();
        let discovery = discovery.clone();
        async move {
            tokio::task::spawn_blocking(move || {
                let output = std::process::Command::new(binary).args(args)
                    .env("PROJECT_MIND_CLI_DISCOVERY", discovery).env("PROJECT_MIND_CLI_TOKEN", TOKEN)
                    .output().unwrap();
                assert!(output.status.success(), "CLI failed: {} {}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
                serde_json::from_slice::<Value>(&output.stdout).unwrap()
            }).await.unwrap()
        }
    };
    let external = tempfile::tempdir().unwrap();
    let source = external.path().join("候选源文件.docx");
    let bytes = b"PK\x03\x04\x00\xffbinary\n\x80";
    fs::write(&source, bytes).unwrap();
    let create = vec!["file".into(), "create".into(), "--project".into(), f.project_id.to_string(),
        "--name".into(), "交付文档.docx".into(), "--source-file".into(), source.to_string_lossy().into(),
        "--request-id".into(), "actual-cli-create".into()];
    let created = run(create.clone()).await;
    let replay = run(create).await;
    assert_eq!(created["data"]["result"]["object"], replay["data"]["result"]["object"]);
    assert_eq!(created["data"]["result"]["operationId"], replay["data"]["result"]["operationId"]);
    assert!(created["data"]["result"]["object"]["id"].is_string());
    let hash = format!("sha256:{:x}", Sha256::digest(bytes));
    assert_eq!(created["data"]["result"]["contentHash"], hash);
    let target = external.path().join("download-target.json");
    fs::write(&target, serde_json::to_vec(&json!({"object":created["data"]["result"]["object"],
        "versionNumber":1,"expectedContentHash":hash})).unwrap()).unwrap();
    let downloaded = external.path().join("下载文档.docx");
    let result = run(vec!["file".into(), "download".into(), "--input-file".into(), target.to_string_lossy().into(),
        "--out".into(), downloaded.to_string_lossy().into()]).await;
    assert_eq!(fs::read(downloaded).unwrap(), bytes);
    assert_eq!(result["data"]["contentHash"], hash);
    assert_eq!(result["data"]["byteLength"], bytes.len());
    assert!(result["data"].get("base64").is_none());
    let object = serde_json::from_value(created["data"]["result"]["object"].clone()).unwrap();
    assert_eq!(f.versions(&object).await["versions"].as_array().unwrap().len(), 1);
    // Exercise the same File after another version is saved. A historical
    // download must never silently follow the current version.
    let id = created["data"]["result"]["object"]["id"].as_str().unwrap().to_owned();
    let project = f.project_id.to_string();
    let later = b"PK\x03\x04second version";
    fs::write(&source, later).unwrap();
    run(vec!["file".into(), "update".into(), id.clone(), "--project".into(), project.clone(),
        "--expected-version".into(), "1".into(), "--expected-hash".into(), hash.clone(),
        "--source-file".into(), source.to_string_lossy().into(), "--request-id".into(), "update-v2".into()]).await;
    let history = run(vec!["file".into(),"versions".into(),"list".into(),id.clone(),
        "--project".into(),project.clone()]).await;
    assert_eq!(history["data"]["currentVersionNumber"], 2);
    let vid = history["data"]["versions"][1]["id"].as_str().unwrap().to_owned();
    let old = run(vec!["file".into(),"versions".into(),"get".into(),id.clone(),vid,
        "--project".into(),project.clone()]).await;
    assert_eq!(old["data"]["version"]["contentHash"],hash);
    for (version,expected) in [(Some("1"),bytes.as_slice()),(None,later.as_slice())] {
        let path = external.path().join(if version.is_some() {"old.docx"} else {"current.docx"});
        let mut args = vec!["file".into(),"download".into(),id.clone(),"--project".into(),project.clone(),
            "--out".into(),path.to_string_lossy().into()];
        if let Some(v) = version { args.extend(["--version".into(),v.into()]); }
        let saved = run(args).await;
        assert!(saved["data"].get("base64").is_none());
        assert_eq!(fs::read(path).unwrap(),expected);
    }

    let text = |words: &[&str]| {
        let mut args: Vec<String> = words.iter().map(|s|s.to_string()).collect();
        args.extend(["--project".into(),project.clone()]);
        run(args)
    };
    let first = text(&["file","create","--name","example.txt","--body","alpha","--request-id","text-1"]).await;
    let id = first["data"]["result"]["object"]["id"].as_str().unwrap();
    let hash = first["data"]["result"]["contentHash"].as_str().unwrap();
    let history = text(&["file","versions","list",id]).await;
    let vid = history["data"]["versions"][0]["id"].as_str().unwrap();
    let next = text(&["file","patch",id,"--old","alpha","--new","beta","--expected-version","1",
        "--expected-hash",hash,"--request-id","text-2"]).await;
    assert_eq!(f.bytes(&next["data"]),b"beta");
    let hash = next["data"]["result"]["receipt"]["contentHash"].as_str().unwrap();
    let restored = text(&["file","restore",id,vid,"--expected-version","2","--expected-hash",hash,"--request-id","text-3"]).await;
    assert_eq!(f.bytes(&restored["data"]),b"alpha");
    let op = restored["data"]["operation"]["operationId"].as_str().unwrap();
    let undone = run(["operation","undo",op,"--base-revision","3","--request-id","text-4"].into_iter().map(String::from).collect()).await;
    assert!(undone["data"]["operation"]["operationId"].is_string());
}

#[path = "schedule_cli_tests.rs"]
mod schedule_cli_tests;
