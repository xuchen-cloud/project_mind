//! Preflighted, ordered native DTO batches.
use super::{
    exit_code, parse_options, registry, required_connection, write_request_id, CliBridge,
    CliOutput, Options,
};
use crate::agent::errors::{AgentError, AgentResult, ApiResponse, ErrorCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
const MAX_OUTPUT: usize = 8 * 1024 * 1024;
pub(super) const HELP: &str = "Usage: mind batch [--input-file PATH|-] [--json] [--workspace PATH --connection ID]\nRead 1–100 JSONL native requests from stdin (default) or a UTF-8/BOM file.\nEach row: {\"method\":\"contact.search\",\"params\":{\"query\":\"Ada\"}}\nAll rows are validated before connecting. DTO scope must be explicit per row.\nMutations require distinct requestId values. Output is compact JSONL. Stops on\nfirst failure; earlier writes remain committed. No rollback or retries.\nLimits: input 2 MiB, output 8 MiB. --help works offline.\n";
fn invalid(s: impl Into<String>) -> AgentError {
    AgentError::new(ErrorCode::InvalidArgument, s)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    method: String,
    params: Value,
}
struct Request {
    row: usize,
    input: Row,
    id: String,
}
fn prepare(row: usize, input: Row, ids: &mut HashSet<String>) -> AgentResult<Request> {
    let read =
        registry::is_read_only(&input.method).ok_or_else(|| invalid("Unknown native method"))?;
    registry::validate(&input.method, &input.params)?;
    let id = if read {
        super::request_id()
    } else {
        write_request_id(&Options::default(), &input.params)?
    };
    if !read && !ids.insert(id.clone()) {
        return Err(invalid("Duplicate mutation requestId"));
    }
    Ok(Request { row, input, id })
}

pub(super) fn writes(
    options: &Options,
    method: &str,
    params: Vec<Value>,
    bridge: &mut impl CliBridge,
    sink: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let mut ids = HashSet::new();
    let requests = params
        .into_iter()
        .enumerate()
        .map(|(index, params)| {
            prepare(
                index + 1,
                Row {
                    method: method.into(),
                    params,
                },
                &mut ids,
            )
        })
        .collect();
    execute(options, requests, bridge, sink, false)
}

fn preflight(text: &str) -> AgentResult<Vec<Request>> {
    let mut requests = Vec::new();
    let mut ids = HashSet::new();
    for (index, line) in text.trim_start_matches('\u{feff}').lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let row = index + 1;
        let parsed = (|| {
            let input: Row = serde_json::from_str(line)
                .map_err(|e| invalid(format!("Invalid JSON request: {e}")))?;
            prepare(row, input, &mut ids)
        })()
        .map_err(|e: AgentError| invalid(format!("Batch row {row}: {}", e.message)))?;
        requests.push(parsed);
        if requests.len() > 100 {
            return Err(invalid("Batch accepts at most 100 nonblank rows"));
        }
    }
    if requests.is_empty() {
        return Err(invalid("Batch requires at least one request"));
    }
    Ok(requests)
}
pub(super) fn run(
    args: &[String],
    bridge: &mut impl CliBridge,
    sink: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let mut options = match parse_options(args) {
        Ok(options) => options,
        Err(error) => return super::response(super::request_id(), Err(error)),
    };
    if options.help {
        return CliOutput {
            stdout: HELP.into(),
            stderr: String::new(),
            exit_code: 0,
        };
    }
    let prepared = (|| {
        if !options.positionals.is_empty()
            || options.flags.iter().any(|flag| {
                !matches!(
                    flag.as_str(),
                    "--workspace" | "--connection" | "--input-file" | "--json"
                )
            })
        {
            return Err(invalid(
                "Use mind batch [--input-file PATH|-] [--json]; supply scopes in each DTO",
            ));
        }
        super::cli_convenience::environment(&mut options, "batch", |name| {
            std::env::var(name).ok()
        })?;
        required_connection(&options)?;
        let text =
            super::read_text_file(options.input_file.as_deref().unwrap_or("-"), "--input-file")?;
        preflight(&text)
    })();
    execute(&options, prepared, bridge, sink, false)
}

pub(super) fn create_todos(
    mut options: Options,
    bridge: &mut impl CliBridge,
    sink: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let prepared = (|| {
        if options.flags.iter().any(|flag| {
            !matches!(
                flag.as_str(),
                "--workspace"
                    | "--connection"
                    | "--project"
                    | "--workspace-scope"
                    | "--request-id"
                    | "--priority"
                    | "--due-date"
                    | "--json"
                    | "--format"
            )
        }) || options.format.as_deref().is_some_and(|f| f != "json")
        {
            return Err(invalid("Positional Todo creation accepts scope, --priority, --due-date, --request-id and --json; see mind todo create --help"));
        }
        super::cli_convenience::environment(&mut options, "todo.create", |name| {
            std::env::var(name).ok()
        })?;
        let prefix = super::stable_request_id(&options)?;
        if options.positionals.len() > 100 {
            return Err(invalid("At most 100 Todos per command"));
        }
        let mut requests = Vec::new();
        for (i, content) in options.positionals.iter().enumerate() {
            let row = i + 1;
            if content.trim().is_empty() {
                return Err(invalid(format!("Todo {row} is empty")));
            }
            let id = if options.positionals.len() == 1 {
                prefix.to_owned()
            } else {
                format!("{prefix}:{row}")
            };
            if id.len() > 128 {
                return Err(invalid("Derived Todo request ID exceeds 128 bytes"));
            }
            let params = super::todo_create_input(&options, Some(content), &id)?;
            registry::validate("todo.create", &params)?;
            requests.push(Request {
                row,
                input: Row {
                    method: "todo.create".into(),
                    params,
                },
                id,
            });
        }
        Ok(requests)
    })();
    let compact = !options.json && options.format.is_none();
    execute(&options, prepared, bridge, sink, compact)
}

fn execute(
    options: &Options,
    prepared: AgentResult<Vec<Request>>,
    bridge: &mut impl CliBridge,
    mut sink: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
    compact_todos: bool,
) -> CliOutput {
    let requests = match prepared {
        Ok(requests) => requests,
        Err(error) => {
            return CliOutput {
                stdout: String::new(),
                stderr: format!("{}; no calls made.\n", error.message),
                exit_code: exit_code(&error),
            }
        }
    };
    let mut stdout = String::new();
    let mut completed = 0;
    let mut active = 0;
    let mut mutation = false;
    let mut active_id = String::new();
    let result = (|| -> AgentResult<()> {
        let (workspace, connection) = required_connection(options)?;
        let mut total = 0;
        for request in requests {
            active = request.row;
            active_id = request.id.clone();
            mutation = registry::is_read_only(&request.input.method) == Some(false);
            let result = bridge.call(
                workspace,
                connection,
                &request.input.method,
                request.input.params,
                &request.id,
            );
            let failure = result.as_ref().err().cloned();
            let line = match result {
                Ok(data) if compact_todos => {
                    let (Some(id), Some(op)) = (
                        data["result"]["object"]["id"].as_str(),
                        data["operation"]["operationId"].as_str(),
                    ) else {
                        return Err(AgentError::new(
                            ErrorCode::RuntimeIncompatible,
                            "Missing native Todo creation receipt",
                        ));
                    };
                    format!("todo {id} created operationId={op} requestId={active_id}\n")
                }
                result => {
                    let mut envelope =
                        serde_json::to_value(ApiResponse::from_result(request.id, result))
                            .expect("response JSON");
                    envelope["row"] = json!(active);
                    format!("{envelope}\n")
                }
            };
            total += line.len();
            if total > MAX_OUTPUT {
                return Err(AgentError::new(
                    ErrorCode::BudgetExceeded,
                    "Batch output exceeds 8 MiB",
                ));
            }
            if let Some(output) = sink.as_deref_mut() {
                output(&line)?;
            } else {
                stdout.push_str(&line);
            }
            if let Some(error) = failure {
                return Err(error);
            }
            completed += 1;
            mutation = false;
        }
        Ok(())
    })();
    match result {
        Ok(()) => CliOutput {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        },
        Err(error) => CliOutput {
            stdout,
            exit_code: exit_code(&error),
            stderr: format!(
                "Batch stopped at row {active} (requestId={active_id}); {completed} prior successes; no rollback. {}{}\n",
                error.message,
                if mutation {
                    " Write outcome may be uncertain; inspect native receipt before retrying with the same requestId."
                } else {
                    ""
                }
            ),
        },
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_late_invalid_row() {
        assert!(preflight("{\"method\":\"contact.search\",\"params\":{\"query\":\"Ada\"}}\n{\"method\":\"shell\",\"params\":{}}").is_err());
    }
    #[test]
    fn supports_bom_blank_lines_and_physical_rows() {
        let rows =
            preflight("\u{feff}\n{\"method\":\"contact.search\",\"params\":{\"query\":\"Ada\"}}\n")
                .unwrap();
        assert_eq!(rows[0].row, 2);
    }
    #[test]
    fn rejects_unknown_envelope_fields() {
        assert!(
            preflight("{\"method\":\"contact.search\",\"params\":{},\"command\":\"ls\"}").is_err()
        );
    }
}
