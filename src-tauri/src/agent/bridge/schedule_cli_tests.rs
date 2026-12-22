//! Opt-in native CLI → authenticated bridge → real Node schedule transport.
use super::super::{
    schedules,
    transport::{BridgeCallFuture, BridgeHandler},
};
use super::*;
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
};
struct Node(Child);
impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn node(home: &std::path::Path) -> (Node, String) {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap();
    let bundled = root.join("packages/agent-host/runtime/darwin-arm64/node");
    let mut child = Command::new(if bundled.is_file() {
        bundled
    } else {
        "node".into()
    })
    .arg(root.join("packages/dsh-assistant/test/fixtures/cli-schedules.mjs"))
    .arg(home)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .spawn()
    .unwrap();
    let mut url = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut url)
        .unwrap();
    assert!(url.starts_with("http://127.0.0.1:"));
    (Node(child), format!("{}?token=fixture", url.trim()))
}
struct Handler {
    fixture: Arc<Fixture>,
    url: String,
}
impl SourceUtility for Handler {
    async fn request(&self, _: &str, _: &str, _: &str, _: &[u8]) -> AgentResult<Value> {
        unreachable!()
    }
    async fn session_inventory(
        &self,
        _: &WorkspaceBinding,
        input: &crate::agent::record_list::RecordListInput,
        authorization: &str,
    ) -> AgentResult<Value> {
        crate::dsh_assistant::session_inventory_fixture_transport(
            &self.url,
            json!({"input":input,"authorization":authorization}),
        )
        .await
    }
}
impl BridgeHandler for Handler {
    fn connect(
        &self,
        token: &str,
        input: super::super::protocol::ConnectInput,
    ) -> AgentResult<WorkspaceBinding> {
        self.fixture
            .store
            .db
            .lock()
            .unwrap()
            .agent_connection_authenticate(
                &self.fixture.binding,
                &input.grant_id,
                token,
                &input.request_id,
            )?;
        Ok(self.fixture.binding.clone())
    }
    fn call<'a>(&'a self, token: &'a str, input: CallInput) -> BridgeCallFuture<'a> {
        Box::pin(async move {
            if input.method == "session.list" {
                return dispatch::execute(
                    &self.fixture.store,
                    &self.fixture.enabled,
                    token,
                    input,
                    &Unused,
                    self,
                )
                .await;
            }
            let connection = ConnectionStore {
                inner: &self.fixture.store,
                enabled: &self.fixture.enabled,
                token,
                input: &input,
            };
            let request = schedules::prepare_request(&input)?;
            connection.with_authenticated(|binding, _, _, caller| {
                schedules::authorize(&caller, binding, &input.method)
            })?;
            let result = crate::dsh_assistant::schedule_fixture_transport(&self.url, request).await;
            connection.with_authenticated(|binding, _, _, caller| {
                schedules::authorize(&caller, binding, &input.method)
            })?;
            result
        })
    }
}
#[tokio::test]
#[ignore = "requires PROJECT_MIND_TEST_CLI pointing to the freshly built CLI and Node"]
async fn actual_cli_schedules_persist_and_replay_after_runtime_restart() {
    let binary = std::path::PathBuf::from(
        std::env::var_os("PROJECT_MIND_TEST_CLI").expect("set PROJECT_MIND_TEST_CLI"),
    );
    assert!(binary.is_absolute() && binary.is_file());
    let f = Arc::new(Fixture::new());
    const SCHEDULE_GRANT: &str = "33333333333333333333333333333333";
    f.store
        .db
        .lock()
        .unwrap()
        .agent_connection_create(
            &f.binding,
            &ConnectionCreateInput {
                all_projects: true,
                client_label: "Schedule fixture".into(),
                workspace_content: true,
                project_ids: vec![],
                write_operations: vec!["schedule.manage".into()],
            },
            SCHEDULE_GRANT,
            TOKEN,
        )
        .unwrap();
    let discovery = f._root.path().join("schedule-discovery.json");
    let run = |words: Vec<String>| {
        let binary = binary.clone();
        let discovery = discovery.clone();
        let workspace = f._root.path().to_owned();
        async move {
            tokio::task::spawn_blocking(move || {
                let output = Command::new(binary)
                    .args(words)
                    .args(["--json", "--connection", SCHEDULE_GRANT, "--workspace"])
                    .arg(workspace)
                    .env("PROJECT_MIND_CLI_DISCOVERY", discovery)
                    .env("PROJECT_MIND_CLI_TOKEN", TOKEN)
                    .output()
                    .unwrap();
                let value: Value = serde_json::from_slice(&output.stdout)
                    .unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&output.stderr)));
                (output.status.success(), value)
            })
            .await
            .unwrap()
        }
    };
    let create: Vec<String> = [
        "schedule",
        "create",
        "Fixture",
        "--body",
        "Fixture prompt",
        "--session-id",
        "fixture-session",
        "--paused",
        "--start-date",
        "2027-01-01",
        "--time",
        "09:00",
        "--repeat",
        "weekdays",
        "--request-id",
        "CREATE_RID",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    let minimal = f._root.path().join("input.json");
    fs::write(&minimal, r#"{"scope":{"kind":"workspace"}}"#).unwrap();
    let mut original = None;
    for _ in 0..2 {
        let (runtime, url) = node(f._root.path());
        let bridge = super::super::transport::start(
            Arc::new(Handler {
                fixture: f.clone(),
                url,
            }),
            discovery.clone(),
        )
        .await
        .unwrap();
        for args in [
            vec!["session", "list", "--workspace-scope"],
            vec!["session", "list", "--input-file", minimal.to_str().unwrap()],
        ] {
            let (ok, page) = run(args.into_iter().map(String::from).collect()).await;
            assert!(
                ok && page["data"]["items"][0]["id"] == "fixture-session",
                "{page}"
            );
        }
        let (ok, preview) = run([
            "schedule",
            "preview",
            "--start-date",
            "2027-01-01",
            "--time",
            "09:00",
            "--repeat",
            "weekdays",
        ]
        .into_iter()
        .map(String::from)
        .collect())
        .await;
        assert!(
            ok && preview["data"]["occurrences"].as_array().unwrap().len() == 5,
            "{preview}"
        );
        let (ok, created) = run(create.clone()).await;
        assert!(ok, "{created}");
        if let Some(first) = &original {
            assert_eq!(first, &created["data"]);
        } else {
            original = Some(created["data"].clone());
        }
        let (ok, list) = run(vec!["schedule".into(), "list".into()]).await;
        assert!(ok, "{list}");
        assert_eq!(list["data"].as_array().unwrap().len(), 1);
        assert_eq!(list["data"][0]["creationRequestId"], "CREATE_RID");
        let (ok, receipt) = run(["schedule", "receipt", "CREATE_RID"]
            .into_iter()
            .map(String::from)
            .collect())
        .await;
        assert!(
            ok && receipt["data"]["taskId"] == list["data"][0]["id"],
            "{receipt}"
        );
        let (ok, missing) = run(["schedule", "receipt", "constructor"]
            .into_iter()
            .map(String::from)
            .collect())
        .await;
        assert!(
            !ok && missing["error"]["code"] == "NOT_FOUND"
                && missing["error"]["retryable"] == false,
            "{missing}"
        );
        let mut conflicting = create.clone();
        conflicting[2] = "Changed".into();
        let (ok, conflict) = run(conflicting).await;
        assert!(
            !ok && conflict["error"]["code"] == "IDEMPOTENCY_CONFLICT"
                && conflict["error"]["retryable"] == false,
            "{conflict}"
        );
        let (ok, invalid) = run([
            "schedule",
            "preview",
            "--start-date",
            "invalid",
            "--time",
            "09:00",
            "--repeat",
            "weekdays",
        ]
        .into_iter()
        .map(String::from)
        .collect())
        .await;
        assert!(!ok, "{invalid}");
        bridge.stop().await.unwrap();
        drop(runtime);
    }
}
