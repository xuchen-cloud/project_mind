use super::*;
use crate::agent::errors::{AgentError, AgentResult, ErrorCode};
pub(super) fn transport_error() -> AgentError {
    let mut error = AgentError::new(
        ErrorCode::RuntimeUnavailable,
        "Scheduled task runtime transport unavailable",
    );
    error.retryable = true;
    error
}
pub(super) async fn transport(
    url: &Url,
    client: &reqwest::Client,
    cookie: &mut Option<reqwest::header::HeaderValue>,
    request: serde_json::Value,
) -> AgentResult<serde_json::Value> {
    session_transport(url, client, cookie, SessionRequest::ScheduledTasks(request))
        .await
        .map_err(|failure| match failure {
            SessionFailure::Transport => transport_error(),
            SessionFailure::Http(status) => http_error(status),
            SessionFailure::Rejected(value) => public_error(value),
        })
}
fn http_error(status: reqwest::StatusCode) -> AgentError {
    use reqwest::StatusCode;
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            AgentError::new(ErrorCode::ScopeDenied, "Scheduled task access denied")
        }
        StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_MANY_REQUESTS => transport_error(),
        _ if status.is_server_error() => transport_error(),
        _ => AgentError::new(
            ErrorCode::RuntimeIncompatible,
            "Scheduled task endpoint rejected the request",
        ),
    }
}
fn public_error(mut value: serde_json::Value) -> AgentError {
    match value["code"].as_str() {
        Some("MODEL_UNAVAILABLE") => value["code"] = "PROFILE_UNAVAILABLE".into(),
        Some("PERMISSION_DENIED") => value["code"] = "SCOPE_DENIED".into(),
        _ => {}
    }
    serde_json::from_value::<AgentError>(value)
        .map(|mut error| {
            error.details = None;
            error.retryable &= matches!(
                error.code,
                ErrorCode::RuntimeUnavailable | ErrorCode::TimedOut | ErrorCode::RunBusy
            );
            error
        })
        .unwrap_or_else(|_| {
            AgentError::new(
                ErrorCode::RuntimeUnavailable,
                "Scheduled task request failed",
            )
        })
}
fn startup_error(message: String) -> AgentError {
    match message.as_str() {
        TRANSPORT_ERROR | "助手启动超时，请重试" | "助手已退出，请重新打开助手" => {
            transport_error()
        }
        "工作区已关闭" => AgentError::new(ErrorCode::WorkspaceNotOpen, message),
        "工作区已变化" => AgentError::new(ErrorCode::WorkspaceChanged, message),
        "工作区凭据不可用，请重新打开工作区" => {
            AgentError::new(ErrorCode::SecretsLocked, message)
        }
        _ => AgentError::new(
            ErrorCode::RuntimeUnavailable,
            "Scheduled task runtime is unavailable",
        ),
    }
}

fn enabled_tasks(bytes: &[u8]) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct Store {
        version: u32,
        tasks: Vec<Task>,
    }
    #[derive(Deserialize)]
    struct Task {
        enabled: bool,
    }
    let store: Store =
        serde_json::from_slice(bytes).map_err(|error| format!("无法读取定时任务文件：{error}"))?;
    if store.version != 1 {
        return Err("不支持的定时任务文件版本".into());
    }
    Ok(store.tasks.iter().any(|task| task.enabled))
}

fn verify_binding(
    app: &tauri::AppHandle,
    binding: &crate::agent::models::WorkspaceBinding,
) -> Result<(), String> {
    let state = app.state::<crate::AppState>();
    let current = crate::lock_mutex(&state.current_workspace);
    let runtime = current.as_ref().ok_or("工作区已关闭")?;
    if &runtime.agent_binding != binding {
        return Err("工作区已变化".into());
    }
    if !runtime.ai_secrets_unlocked() {
        return Err("工作区凭据不可用，请重新打开工作区".into());
    }
    Ok(())
}

pub(super) async fn request_with_admission(
    app: &tauri::AppHandle,
    binding: &crate::agent::models::WorkspaceBinding,
    request: serde_json::Value,
    admit: impl FnOnce() -> AgentResult<()> + Send,
) -> AgentResult<serde_json::Value> {
    let state = app.state::<DshAssistantState>();
    let mut runtimes = state.lock_runtimes().await;
    if state.stopping.load(Ordering::SeqCst) {
        return Err(transport_error());
    }
    verify_binding(app, binding).map_err(startup_error)?;
    let pending = !crate::lock_mutex(&state.requests).is_empty();
    let inner = runtimes
        .ensure_scope(app, None, pending)
        .await
        .map_err(startup_error)?;
    verify_binding(app, binding).map_err(startup_error)?;
    inner.check_ready(app).map_err(startup_error)?;
    admit()?;
    let process = inner.process.as_mut().expect("ready runtime");
    let value = transport(
        &process.url,
        &process.session_http,
        &mut process.session_cookie,
        request,
    )
    .await?;
    verify_binding(app, binding).map_err(startup_error)?;
    inner.check_ready(app).map_err(startup_error)?;
    Ok(value)
}

pub(super) fn start(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut previous_error = None;
        loop {
            let result = restore(&app).await;
            match result {
                Err(error) => {
                    if previous_error.as_ref() != Some(&error) {
                        eprintln!("Workspace scheduled tasks: {error}");
                    }
                    previous_error = Some(error);
                }
                Ok(()) => previous_error = None,
            }
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
}

async fn restore(app: &tauri::AppHandle) -> Result<(), String> {
    // Copy authority and path before I/O; never hold the Workspace mutex over await.
    let target = {
        let state = app.state::<crate::AppState>();
        let current = crate::lock_mutex(&state.current_workspace);
        current
            .as_ref()
            .filter(|runtime| runtime.ai_secrets_unlocked())
            .map(|runtime| {
                workspace_runtime_home(&runtime.agent_binding.workspace_id).map(|home| {
                    (
                        runtime.agent_binding.clone(),
                        home.join("scheduled-tasks.json"),
                    )
                })
            })
            .transpose()?
    };
    let Some((binding, file)) = target else {
        return Ok(());
    };
    let state = app.state::<DshAssistantState>();
    let host_ready = {
        let mut runtimes = state.lock_runtimes().await;
        if state.stopping.load(Ordering::SeqCst) {
            return Ok(());
        }
        verify_binding(app, &binding)?;
        if runtimes.catalog_revision == state.catalog_revision.load(Ordering::SeqCst)
            && runtimes.scopes.contains_key(&None)
        {
            let scope = runtimes.scope_mut(None)?;
            scope.execution_ready && scope.check_ready(app).is_ok()
        } else {
            false
        }
    };
    let Some(bytes) = restore_store(&file, host_ready).await? else {
        return Ok(());
    };
    if !enabled_tasks(&bytes)? {
        return Ok(());
    }
    let state = app.state::<DshAssistantState>();
    let mut runtimes = state.lock_runtimes().await;
    if state.stopping.load(Ordering::SeqCst) {
        return Ok(());
    }
    verify_binding(app, &binding)?;
    // Execution hosts keep their admitted scheduler. A read-only host has no
    // task runner, so enabled durable tasks explicitly upgrade it once idle.
    let pending = !crate::lock_mutex(&state.requests).is_empty();
    let prevent_replacement = pending
        || (runtimes.catalog_revision == state.catalog_revision.load(Ordering::SeqCst)
            && !history::is_history(runtimes.host_identity.as_ref()));
    let inner = runtimes
        .ensure_scope(app, None, prevent_replacement)
        .await?;
    verify_binding(app, &binding)?;
    inner.check_ready(app)
}

// A live admitted host already owns its scheduler and mutation persistence. Parsing the
// recovery file is needed only when that host is absent or no longer admitted.
async fn restore_store(
    file: &std::path::Path,
    host_ready: bool,
) -> Result<Option<Vec<u8>>, String> {
    if host_ready {
        return Ok(None);
    }
    match tokio::fs::read(file).await {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("{}: {error}", file.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_schedule_errors_preserve_contract_and_hide_unknown_errors() {
        let error = public_error(
            serde_json::json!({"code":"INVALID_ARGUMENT","message":"Invalid rule","retryable":false,"details":{"private":"secret"}}),
        );
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(!error.retryable);
        assert!(error.details.is_none());
        let unknown = public_error(
            serde_json::json!({"code":"gateway/internal","message":"private path","retryable":true}),
        );
        assert!(!unknown.message.contains("private"));
        assert!(!unknown.retryable);
        assert!(transport_error().retryable);
        assert!(http_error(reqwest::StatusCode::SERVICE_UNAVAILABLE).retryable);
        assert!(!http_error(reqwest::StatusCode::FORBIDDEN).retryable);
        assert!(startup_error("助手启动超时，请重试".into()).retryable);
        assert!(!startup_error("工作区已变化".into()).retryable);
        for (code, mapped) in [
            ("MODEL_UNAVAILABLE", ErrorCode::ProfileUnavailable),
            ("PERMISSION_DENIED", ErrorCode::ScopeDenied),
        ] {
            let error =
                public_error(serde_json::json!({"code":code,"message":"Denied","retryable":true}));
            assert_eq!(error.code, mapped);
            assert!(!error.retryable);
        }
    }

    #[tokio::test]
    async fn admitted_host_skips_real_recovery_file_io() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("scheduled-tasks.json");
        let legacy = root.path().join("legacy.json");
        // Reading a directory as a JSON file fails. A resident host never reads it.
        std::fs::create_dir(&file).unwrap();
        assert!(restore_store(&file, true).await.unwrap().is_none());
        assert!(restore_store(&file, false).await.is_err());
        std::fs::remove_dir(&file).unwrap();
        std::fs::write(&legacy, br#"{"version":1,"tasks":[{"enabled":true}]}"#).unwrap();
        assert!(restore_store(&file, false).await.unwrap().is_none());
        let current = br#"{"version":1,"tasks":[{"enabled":true}],"requests":{"saved":"keep"}}"#;
        std::fs::write(&file, current).unwrap();
        let bytes = restore_store(&file, false).await.unwrap().unwrap();
        assert_eq!(bytes, current);
        assert!(enabled_tasks(&bytes).unwrap());
    }

    #[tokio::test]
    async fn scheduled_transport_preserves_native_envelopes_and_null_delete() {
        use axum::{
            http::{header, StatusCode},
            routing::{get, post},
            Json, Router,
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/?token=fixture",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let router = Router::new()
            .route("/", get(|| async { (StatusCode::SEE_OTHER, [(header::SET_COOKIE, "fixture=cookie; HttpOnly")], "") }))
            .route("/api/mind/schedules", post(|Json(frame): Json<serde_json::Value>| async move {
                assert_eq!(frame["method"], "mind/schedules");
                assert_eq!(frame["payload"]["args"]["request"]["requestId"], "fixture-request");
                let operation = frame["payload"]["args"]["request"]["operation"].as_str().unwrap();
                let result = if operation == "delete" { serde_json::json!({"ok":true,"value":null}) }
                    else { serde_json::json!({"ok":false,"error":{"message":"Session was removed","code":"gateway/internal","details":{}}}) };
                Json(serde_json::json!({"type":"server-response","rpcId":frame["rpcId"],"result":result}))
            }));
        let server = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        let client = session_http_client().unwrap();
        let mut cookie = None;
        let deleted = session_request(&url, &client, &mut cookie, SessionRequest::ScheduledTasks(
            serde_json::json!({"operation":"delete","id":"fixture","requestId":"fixture-request"}))).await.unwrap();
        assert!(deleted.is_null());
        assert_eq!(
            session_request(
                &url,
                &client,
                &mut cookie,
                SessionRequest::ScheduledTasks(
                    serde_json::json!({"operation":"create","requestId":"fixture-request"})
                )
            )
            .await
            .unwrap_err(),
            "Session was removed"
        );
        server.abort();
    }

    #[test]
    fn scheduled_restore_uses_the_same_assistant_home_as_node_launch() {
        let root = assistant_data_root().unwrap();
        let workspace = "schedule-fixture-workspace";
        assert_eq!(
            workspace_runtime_home(workspace).unwrap(),
            root.join("projects").join(workspace).join("shared-runtime")
        );
        assert_ne!(
            workspace_runtime_home(workspace)
                .unwrap()
                .join("scheduled-tasks.json"),
            runtime_data_directory(&root, workspace, None)
                .unwrap()
                .join("scheduled-tasks.json")
        );
    }

    #[test]
    fn scheduled_restore_requires_a_valid_enabled_task_store() {
        assert!(!enabled_tasks(br#"{"version":1,"tasks":[]}"#).unwrap());
        assert!(enabled_tasks(br#"{"version":1,"tasks":[{"enabled":true}]}"#).unwrap());
        assert!(!enabled_tasks(br#"{"version":1,"tasks":[{"enabled":false}]}"#).unwrap());
        assert!(enabled_tasks(br#"{"version":2,"tasks":[]}"#).is_err());
        assert!(enabled_tasks(br#"{"version":1,"tasks":[{}]}"#).is_err());
        assert!(enabled_tasks(b"broken").is_err());
    }
}
