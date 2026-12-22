//! User-initiated discovery. Never forward an existing credential to an edited endpoint.
use crate::{ai_network, AppState};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Discovery {
    profile_id: Option<i64>,
    provider_family: String,
    base_url: String,
    api_key: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_provider_model_lists_and_rejects_wrong_shape() {
        let names = |family, json: &str| decode(family, json.as_bytes());
        assert_eq!(
            names(
                "openai_compatible",
                r#"{"data":[{"id":"x"},{"id":"y"},{"id":"x"}]}"#
            )
            .unwrap(),
            ["x", "y"]
        );
        assert_eq!(
            names("anthropic_compatible", r#"{"data":[{"id":"claude"}]}"#).unwrap(),
            ["claude"]
        );
        assert_eq!(
            names(
                "gemini_compatible",
                r#"{"models":[{"name":"models/gemini"}]}"#
            )
            .unwrap(),
            ["gemini"]
        );
        assert!(names("openai_compatible", r#"{"error":"bad"}"#).is_err());
        assert!(names("gemini_compatible", r#"{"models":[{}]}"#).is_err());
    }
}

fn decode(family: &str, bytes: &[u8]) -> Result<Vec<String>, String> {
    let invalid = "服务商返回的模型列表格式无法识别，可手动填写模型 ID";
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| invalid)?;
    let (list, field) = if family == "gemini_compatible" {
        ("models", "name")
    } else {
        ("data", "id")
    };
    let mut seen = std::collections::HashSet::new();
    let mut ids = Vec::new();
    for row in value[list].as_array().ok_or(invalid)? {
        let name = row[field].as_str().ok_or(invalid)?.trim();
        let id = if family == "gemini_compatible" {
            name.strip_prefix("models/").unwrap_or(name)
        } else {
            name
        };
        if id.is_empty() {
            return Err(invalid.into());
        }
        if seen.insert(id) {
            ids.push(id.to_owned());
        }
    }
    Ok(ids)
}

#[tauri::command]
pub(crate) async fn ai_provider_models(
    state: tauri::State<'_, AppState>,
    input: Discovery,
) -> Result<Vec<String>, String> {
    let base = input.base_url.trim().trim_end_matches('/');
    if !valid_endpoint(base) {
        return Err("服务地址仅支持 HTTP 或 HTTPS，不能包含凭据、查询参数或片段".into());
    }
    let binding = state
        .current_workspace()
        .map_err(|e| e.to_string())?
        .agent_binding
        .clone();
    let (key, network) = crate::with_bound_db(state.clone(), Some(&binding), |db| {
        let key = db.provider_request_key(
            input.profile_id,
            &input.provider_family,
            base,
            input.api_key.as_deref(),
        )?;
        Ok((key, db.resolve_ai_network()?))
    })?;
    let family = input.provider_family;
    let address = base.to_owned();
    let ids = tauri::async_runtime::spawn_blocking(move || fetch(&address, &family, key, network))
        .await
        .map_err(|_| "获取模型列表任务已退出")??;
    crate::require_workspace_binding(
        &binding,
        &state
            .current_workspace()
            .map_err(|e| e.to_string())?
            .agent_binding,
    )?;
    Ok(ids)
}

fn fetch(
    base: &str,
    family: &str,
    key: String,
    network: crate::ai_network::ResolvedAiNetwork,
) -> Result<Vec<String>, String> {
    use std::{io::Read, time::Duration};
    let client = ai_network::client_builder(&network)
        .map_err(|_| "请检查网络代理设置")?
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法创建模型列表请求")?;
    let request = client.get(format!("{base}/models"));
    let request = match family {
        "openai_compatible" => request.bearer_auth(key),
        "anthropic_compatible" => request
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01"),
        "gemini_compatible" => request.header("x-goog-api-key", key),
        _ => return Err("该接入类型不支持获取模型列表".into()),
    };
    let response = request
        .send()
        .map_err(|_| "连接失败，请检查地址和网络，或手动填写模型 ID")?;
    if !response.status().is_success() {
        return Err(format!(
            "获取模型列表失败（HTTP {}），请检查凭据和地址，或手动填写模型 ID",
            response.status().as_u16()
        ));
    }
    const LIMIT: u64 = 4 * 1024 * 1024;
    let mut bytes = Vec::new();
    response
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "未能完整读取模型列表")?;
    if bytes.len() as u64 > LIMIT {
        return Err("列表过大，请手动填写模型 ID".into());
    }
    decode(family, &bytes)
}

pub(crate) fn valid_endpoint(base: &str) -> bool {
    reqwest::Url::parse(base).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
    })
}
