//! One native page, including for a single very long Markdown line.
use super::*;
use std::fmt::Write;

pub(super) const USAGES: &str = r#"  mind record|file query TEXT [--project ID | --workspace-scope] [--limit N] [--cursor TOKEN | --all] [--budget-chars N] [--json]
  mind record preview (ID... | -) [--line N] [--limit LINES] [--revision REV] [--cursor TOKEN] [--budget-chars N] [--json]
  mind file preview (ID... | -) [--revision REV] [--cursor TOKEN] [--budget-chars N] [--json]
  mind record blocks get ID [BLOCK_ID] [--base-revision N] [--cursor TOKEN] [--budget-chars N]
"#;

pub(super) fn run(command: &str, mut options: Options, bridge: &mut impl CliBridge) -> CliOutput {
    if options.format.as_deref() == Some("json") {
        options.json = true;
        options.flags.remove("--format");
    }
    let rid = options.request_id.clone().unwrap_or_else(request_id);
    let blocks = command == "record.blocks.get";
    let record = command == "record.preview";
    let result = (|| {
        for flag in &options.flags {
            let common = matches!(
                flag.as_str(),
                "--workspace"
                    | "--connection"
                    | "--project"
                    | "--workspace-scope"
                    | "--request-id"
                    | "--cursor"
                    | "--json"
                    | "--budget-chars"
            );
            if !(common
                || record && matches!(flag.as_str(), "--limit" | "--offset")
                || !blocks && flag == "--revision"
                || !blocks
                    && !record
                    && matches!(flag.as_str(), "--page" | "--paragraphs" | "--version")
                || blocks && flag == "--base-revision")
            {
                return Err(AgentError::new(
                    ErrorCode::InvalidArgument,
                    format!("{command} does not accept {flag}"),
                ));
            }
        }
        if options.positionals.len() != 1 && !(blocks && options.positionals.len() == 2) {
            return Err(invalid(
                "Specify one object ID, with an optional block ID for blocks get",
            ));
        }
        if options.limit == Some(0) {
            return Err(invalid("Line count must be positive"));
        }
        let id = cli_convenience::object_id(&options, Some(&options.positionals[0]))?;
        cli_convenience::environment(
            &mut options,
            if command == "file.preview" {
                "file.get"
            } else {
                "record.get"
            },
            |name| std::env::var(name).ok(),
        )?;
        let scope = scoped(&options)?;
        let (workspace, connection) = required_connection(&options)?;
        let binding = bridge.binding(workspace, connection, &rid)?;
        let (method, mut params) = if blocks {
            (
                "record.blocks.get",
                json!({"object":{"workspaceId":binding.workspace_id,"scope":scope,"kind":"record","id":id.to_string()},
                "blockId":options.positionals.get(1),"revision":options.base_revision,"cursor":options.cursor,"budgetChars":options.budget_chars}),
            )
        } else if record {
            let mut params = record_get_params(&options, id, scope, &binding);
            params["format"] = json!("markdown");
            params["limit"] =
                json!(options
                    .limit
                    .unwrap_or(if options.offset.is_some() { 1 } else { 8 }));
            ("record.get", params)
        } else {
            (
                "source.read",
                cli_convenience::get_params(&options, "file.get", id, &binding)?,
            )
        };
        if !blocks {
            params["budgetChars"] = json!(options.budget_chars.unwrap_or(2000));
        }
        registry::validate(method, &params)?;
        let data = bridge.call(workspace, connection, method, params.clone(), &rid)?;
        if !blocks {
            let object = if record {
                &params["object"]
            } else {
                &params["source"]["object"]
            };
            if data["sourceRef"]["object"] != *object
                || !data["text"].is_string()
                || options
                    .revision
                    .as_ref()
                    .is_some_and(|r| data["sourceRef"]["revision"] != *r)
            {
                return Err(AgentError::new(
                    ErrorCode::RuntimeIncompatible,
                    "Preview did not match the requested source",
                ));
            }
        }
        Ok(data)
    })();
    if blocks || options.json || result.is_err() {
        return response(rid, result);
    }
    let data = result.unwrap();
    let text = data["text"].as_str().unwrap();
    let mut stdout = String::new();
    let mut stderr = String::new();
    if record {
        let start = data["window"]["startLine"].as_u64().unwrap_or(1);
        for (i, line) in text.lines().enumerate() {
            writeln!(stdout, "{}\t{line}", start + i as u64).unwrap();
        }
    } else {
        stdout.push_str(text);
        if data
            .pointer("/extraction/coverage/complete")
            .and_then(Value::as_bool)
            == Some(false)
        {
            stderr.push_str("Partial file extraction.\n");
        }
    }
    if let Some(cursor) = data["nextCursor"].as_str() {
        writeln!(
            stderr,
            "Preview truncated. Continue with the same options and --cursor {cursor}"
        )
        .unwrap();
    }
    CliOutput {
        stdout,
        stderr,
        exit_code: 0,
    }
}
