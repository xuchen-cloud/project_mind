//! Shared inventory modes, filters and safe response budgeting.
use super::errors::{AgentError, AgentResult, ErrorCode};
use serde::{Deserialize, Serialize};

#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ListMode {
    #[default]
    Metadata,
    Detail,
}

/// The Session bridge shares inventory paging but has no tag filters.
#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SessionListInput {
    pub scope: super::models::Scope,
    #[serde(default)]
    pub mode: ListMode,
    #[serde(default)]
    #[schemars(length(max = 50))]
    pub ids: Vec<String>,
    #[schemars(length(min = 1, max = 256))]
    pub title_query: Option<String>,
    #[schemars(length(min = 1, max = 256))]
    pub content_query: Option<String>,
    #[schemars(length(max = 2048))]
    pub cursor: Option<String>,
    /// Defaults to 20. Zero counts only.
    #[schemars(range(min = 0, max = 50))]
    pub limit: Option<usize>,
    /// Defaults to 4000 serialized characters.
    #[schemars(range(min = 1, max = 12000))]
    pub budget_chars: Option<usize>,
}

impl From<SessionListInput> for super::record_list::RecordListInput {
    fn from(input: SessionListInput) -> Self {
        Self {
            scope: input.scope,
            mode: input.mode,
            ids: input.ids,
            title_query: input.title_query,
            content_query: input.content_query,
            tag: None,
            tag_ids: Vec::new(),
            cursor: input.cursor,
            limit: input.limit,
            budget_chars: input.budget_chars,
        }
    }
}

pub(crate) fn validate_filters(
    ids: &[String],
    title: Option<&str>,
    content: Option<&str>,
) -> AgentResult<()> {
    if ids.len() > 50
        || ids.iter().any(|id| id.is_empty() || id.len() > 128)
        || [title, content]
            .into_iter()
            .flatten()
            .any(|query| query.trim().is_empty() || query.chars().count() > 256)
    {
        return Err(AgentError::new(
            ErrorCode::InvalidArgument,
            "Invalid list IDs or query (maximum 50 IDs and 256 query characters)",
        ));
    }
    Ok(())
}

pub(crate) fn budget_error(title: &str, object: serde_json::Value, required: usize) -> AgentError {
    AgentError::new(ErrorCode::BudgetExceeded, "List item does not fit the response budget; increase budgetChars or use metadata mode")
        .with_details(serde_json::json!({"title":title.chars().take(120).collect::<String>(),"object":object,"minimumBudgetChars":required}))
}
