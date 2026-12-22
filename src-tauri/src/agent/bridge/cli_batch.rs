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
pub(super) const HELP: &str = "Usage: mind batch -- COMMAND ARGS :: COMMAND ARGS ...\nExample: mind batch -- record query term :: todo list --status unfinished\nUses runtime binding, one scope per command, no nested batches. Validates each command as it runs. A standalone :: separates commands. Stops at first nonzero exit.\n\nUsage: mind batch [--input-file PATH|-] [--json] [--workspace PATH --connection ID]\nRead 1–100 JSONL native requests from stdin (default) or a UTF-8/BOM file.\nEach row: {\"method\":\"contact.search\",\"params\":{\"query\":\"Ada\"}}\nAll rows are validated before connecting. DTO scope must be explicit per row.\nMutations require distinct requestId values. Output is compact JSONL. Stops on\nfirst failure; earlier writes remain committed. No rollback or retries.\nLimits: input 2 MiB, output 8 MiB. --help works offline.\n";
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
    let compact =
        !options.json && matches!(method, "todo.create" | "todo.update" | "schedule.update");
    execute(options, requests, bridge, sink, compact)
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
    if args.first().is_some_and(|a| a == "--") {
        return commands(&args[1..], bridge, sink);
    }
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
    compact: bool,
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
            let mut result = bridge.call(
                workspace,
                connection,
                &request.input.method,
                request.input.params,
                &request.id,
            );
            if !options.json && options.input_file.is_none()
                && matches!(request.input.method.as_str(), "schedule.create" | "schedule.run")
            {
                if let Ok(Value::Object(task)) = &mut result { task.remove("prompt"); }
            }
            let failure = result.as_ref().err().cloned();
            let line = match result {
                Ok(data) if compact && request.input.method == "schedule.update" => {
                    let id = data["id"].as_str().ok_or_else(|| {
                        AgentError::new(ErrorCode::RuntimeIncompatible, "Missing scheduled task ID")
                    })?;
                    format!(
                        "schedule {id} enabled={} requestId={active_id}\n",
                        data["enabled"]
                    )
                }
                Ok(data) if compact => {
                    let (Some(id), Some(op)) = (
                        data["result"]["object"]["id"].as_str(),
                        data["operation"]["operationId"].as_str(),
                    ) else {
                        return Err(AgentError::new(
                            ErrorCode::RuntimeIncompatible,
                            "Missing native Todo receipt",
                        ));
                    };
                    let action = if request.input.method == "todo.create" {
                        "created"
                    } else {
                        "updated"
                    };
                    let revision = data["operation"]["afterRevision"]
                        .as_u64()
                        .map(|v| format!(" revision={v}"))
                        .unwrap_or_default();
                    format!("todo {id} {action} operationId={op} requestId={active_id}{revision}\n")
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
/// A shell has already split these arguments. Never evaluate shell source or
/// split ordinary argument strings. Only a standalone :: separates commands.
pub(super) fn commands(
    args: &[String],
    bridge: &mut impl CliBridge,
    mut sink: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let mut out = CliOutput {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 0,
    };
    let rows: Vec<_> = args.split(|a| a == "::").collect();
    let mut ids = HashSet::new();
    let check = (|| {
        if rows.len() > 100 {
            return Err(invalid("At most 100 commands per batch"));
        }
        for (index, row) in rows.iter().enumerate() {
            let Some(first) = row.first() else {
                return Err(invalid("Empty batch command"));
            };
            if matches!(first.as_str(), "batch" | "mcp" | "mind") || first.starts_with('-') {
                return Err(invalid(
                    "Use command words after batch -- without mind, batch or mcp",
                ));
            }
            // The cached bridge is tied to the runtime's single authorized binding.
            let mut flags = row.iter().take_while(|arg| arg.as_str() != "--");
            while let Some(arg) = flags.next() {
                let (flag, attached) = super::cli_syntax::flag(arg);
                if matches!(flag, "--workspace" | "--connection") {
                    return Err(invalid("batch -- uses runtime binding. Select scope per command with --project or --workspace-scope"));
                }
                if flag == "--request-id" {
                    let id = attached
                        .or_else(|| flags.next().map(String::as_str))
                        .filter(|s| !s.is_empty() && s.len() <= 128 && !s.starts_with("--"))
                        .ok_or_else(|| {
                            invalid(format!("Invalid request ID for command {}", index + 1))
                        })?;
                    if !ids.insert(id) {
                        return Err(invalid("Duplicate --request-id in command batch"));
                    }
                }
            }
        }
        Ok(())
    })();
    if let Err(error) = check {
        return super::response(super::request_id(), Err(error));
    }
    let mut remaining = MAX_OUTPUT;
    for (index, row) in rows.iter().enumerate() {
        let newline = std::cell::Cell::new(true);
        let mut write = |s: &str| -> AgentResult<()> {
            if s.len() > remaining {
                return Err(AgentError::new(
                    ErrorCode::BudgetExceeded,
                    "Batch output exceeds 8 MiB",
                ));
            }
            remaining -= s.len();
            if !s.is_empty() {
                newline.set(s.ends_with('\n'));
            }
            if let Some(send) = sink.as_deref_mut() {
                send(s)
            } else {
                out.stdout.push_str(s);
                Ok(())
            }
        };
        let result = super::run_with_bridge_output(row, bridge, Some(&mut write));
        let sent = write(&result.stdout).and_then(|_| {
            if !newline.get() && index + 1 < rows.len() {
                write("\n")
            } else {
                Ok(())
            }
        });
        if !result.stderr.is_empty() {
            out.stderr
                .push_str(&format!("Command {}: {}", index + 1, result.stderr));
        }
        if let Err(error) = sent {
            out.stderr.push_str(&format!("{}\n", error.message));
            out.exit_code = exit_code(&error);
        } else {
            out.exit_code = result.exit_code;
        }
        if out.exit_code != 0 {
            out.stderr.push_str(&format!(
                "Stopped at command {} of {}. Earlier changes remain committed.\n",
                index + 1,
                rows.len()
            ));
            break;
        }
    }
    out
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
