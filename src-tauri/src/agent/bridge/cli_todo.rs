//! Sequential parent-status convenience commands; native authority and CAS apply.
use super::*;

const HELP: &str = "Usage: mind todo done|reopen ID... --request-id PREFIX [--project ID|--workspace-scope] [--workspace PATH --connection ID] [--json]\nAt most 100 distinct positive IDs. Parent status only; children are unchanged.\nReads current revision and writes with CAS; stops on first error. No automatic retry or atomic batch.\nOne target uses PREFIX; multiple targets use PREFIX:todo:ID. Already desired status skips writing.\nAfter uncertain failure inspect native outcome; retain the request ID and original update payload.\n";

fn targets(options: &Options) -> AgentResult<Vec<i64>> {
    for flag in &options.flags {
        if !matches!(
            flag.as_str(),
            "--request-id"
                | "--project"
                | "--workspace-scope"
                | "--workspace"
                | "--connection"
                | "--json"
                | "--help"
                | "-h"
        ) {
            return Err(invalid("Unsupported option for todo done/reopen"));
        }
    }
    if options.project.is_some() && options.workspace_scope {
        return Err(invalid("Choose exactly one scope"));
    }
    if options
        .request_id
        .as_deref()
        .is_none_or(|id| id.trim().is_empty())
    {
        return Err(invalid("--request-id is required and must not be empty"));
    }
    if options.positionals.is_empty() || options.positionals.len() > 100 {
        return Err(invalid("Supply between 1 and 100 Todo IDs"));
    }
    let mut seen = std::collections::HashSet::new();
    let ids: Vec<i64> = options
        .positionals
        .iter()
        .map(|id| {
            let id = id
                .parse::<i64>()
                .ok()
                .filter(|id| *id > 0)
                .ok_or_else(|| invalid("Todo IDs must be positive integers"))?;
            if !seen.insert(id) {
                return Err(invalid("Duplicate Todo ID"));
            }
            Ok(id)
        })
        .collect::<AgentResult<_>>()?;
    for id in &ids {
        if target_request_id(options.request_id.as_deref().unwrap(), ids.len(), *id).len() > 128 {
            return Err(invalid("Derived request ID exceeds 128 bytes"));
        }
    }
    Ok(ids)
}

fn target_request_id(prefix: &str, count: usize, id: i64) -> String {
    if count == 1 {
        prefix.to_owned()
    } else {
        format!("{prefix}:todo:{id}")
    }
}

pub(super) fn run(
    args: &[String],
    bridge: &mut impl CliBridge,
    mut output: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let mut accumulated = CliOutput {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 0,
    };
    let mut rid = String::new();
    let mut json_output = args.iter().any(|s| s == "--json");
    let mut active = None;
    let mut base_revision = None;
    let result = (|| -> AgentResult<()> {
        let status = match args.first().map(String::as_str) {
            Some("done") => "finished",
            Some("reopen") => "unfinished",
            _ => return Err(invalid("Expected done or reopen")),
        };
        let mut options = parse_options(&args[1..])?;
        json_output = options.json;
        if options.help {
            accumulated.stdout = HELP.into();
            return Ok(());
        }
        let ids = targets(&options)?;
        cli_convenience::environment(&mut options, "todo.get", |name| std::env::var(name).ok())?;
        scoped(&options)?;
        let (workspace, connection) = required_connection(&options)?;
        let prefix = options.request_id.as_deref().unwrap();
        for (index, id) in ids.iter().enumerate() {
            active = Some((index + 1, *id));
            base_revision = None;
            rid = target_request_id(prefix, ids.len(), *id);
            let binding = bridge.binding(workspace, connection, &rid)?;
            let params = cli_convenience::get_params(&options, "todo.get", *id, &binding)?;
            registry::validate("todo.get", &params)?;
            let expected_object = params["target"].clone();
            let current = bridge.call(workspace, connection, "todo.get", params, &rid)?;
            if current["object"] != expected_object {
                return Err(invalid("Native Todo read returned a different ObjectRef"));
            }
            let revision = current["revision"]
                .as_u64()
                .filter(|v| *v > 0)
                .ok_or_else(|| invalid("Native Todo read omitted valid revision"))?;
            if !matches!(
                current["snapshot"]["status"].as_str(),
                Some("finished" | "unfinished")
            ) {
                return Err(invalid("Native Todo read returned invalid status"));
            }
            base_revision = Some(revision);
            let skipped = current["snapshot"]["status"] == status;
            let data = if skipped {
                current
            } else {
                let params = json!({"requestId":rid,"input":{"target":current["object"],"expectedRevision":revision,"changes":[{"change":"status","status":status}]}});
                registry::validate("todo.update", &params)?;
                bridge.call(workspace, connection, "todo.update", params, &rid)?
            };
            let line = if json_output {
                response(
                    rid.clone(),
                    Ok(json!({"index":index+1,"id":id,"skipped":skipped,"native":data})),
                )
                .stdout
            } else {
                format!(
                    "{}: todo {} {} requestId={}{}{}\n",
                    index + 1,
                    id,
                    if skipped {
                        "already desired status"
                    } else {
                        status
                    },
                    rid,
                    data["operation"]["operationId"]
                        .as_str()
                        .map(|v| format!(" operationId={v}"))
                        .unwrap_or_default(),
                    if skipped {
                        format!(" revision={revision}")
                    } else {
                        data["operation"]["afterRevision"]
                            .as_u64()
                            .map(|v| format!(" revision={v}"))
                            .unwrap_or_default()
                    }
                )
            };
            if let Some(sink) = output.as_mut() {
                sink(&line)?;
            } else {
                accumulated.stdout.push_str(&line);
            }
        }
        Ok(())
    })();
    if let Err(error) = result {
        let mut failure = response(rid.clone(), Err(error));
        if json_output {
            let mut value: Value = serde_json::from_str(&failure.stdout).expect("response JSON");
            if let Some((index, id)) = active {
                value["index"] = json!(index);
                value["id"] = json!(id);
            }
            value["baseRevision"] = json!(base_revision);
            failure.stdout = format!("{}\n", value);
        }
        if json_output {
            if let Some(sink) = output.as_mut() {
                if let Err(error) = sink(&failure.stdout) {
                    failure.stderr.push_str(&error.message);
                }
            } else {
                accumulated.stdout.push_str(&failure.stdout);
            }
        }
        accumulated.exit_code = failure.exit_code;
        accumulated.stderr.push_str(&failure.stderr);
        if let Some(revision) = base_revision {
            accumulated
                .stderr
                .push_str(&format!("Base revision: {revision}\n"));
        }
        if let Some((index, id)) = active {
            accumulated.stderr.push_str(&format!("Stopped at index {index}, todo {id}, requestId={rid}. Prior receipts remain valid. Inspect native outcome before recovery; no automatic retry.\n"));
        }
    }
    accumulated
}

#[cfg(test)]
mod tests {
    use super::*;
    fn options(args: &[&str]) -> Options {
        parse_options(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap()
    }
    #[test]
    fn validates_all_targets_before_io() {
        assert!(targets(&options(&["1", "2", "--request-id", "stable"])).is_ok());
        for args in [
            vec!["1"],
            vec!["0", "--request-id", "x"],
            vec!["1", "01", "--request-id", "x"],
            vec!["1", "--request-id", "x", "--dry-run"],
            vec![
                "1",
                "--request-id",
                "x",
                "--project",
                "1",
                "--workspace-scope",
            ],
        ] {
            assert!(targets(&options(&args)).is_err());
        }
    }
    #[test]
    fn caps_batch() {
        let mut o = options(&["--request-id", "x"]);
        o.positionals = (1..=101).map(|i| i.to_string()).collect();
        assert!(targets(&o).is_err());
    }
    struct Mock {
        calls: Vec<(String, Value)>,
        finished: bool,
        fail: bool,
    }
    impl CliBridge for Mock {
        fn binding(&mut self, _: &Path, _: &str, _: &str) -> AgentResult<WorkspaceBinding> {
            Ok(WorkspaceBinding {
                workspace_id: "w".into(),
                generation: "g".into(),
            })
        }
        fn call(
            &mut self,
            _: &Path,
            _: &str,
            method: &str,
            params: Value,
            _: &str,
        ) -> AgentResult<Value> {
            self.calls.push((method.into(), params.clone()));
            if method == "todo.get" {
                return Ok(
                    json!({"object":params["target"],"revision":7,"snapshot":{"status":if self.finished {"finished"}else{"unfinished"}}}),
                );
            }
            if self.fail {
                return Err(AgentError::new(ErrorCode::RevisionConflict, "stale"));
            }
            Ok(json!({"operation":{"operationId":"op1","afterRevision":8}}))
        }
    }
    fn command() -> Vec<String> {
        [
            "done",
            "1",
            "2",
            "--request-id",
            "stable",
            "--workspace",
            "/tmp",
            "--connection",
            "0123456789abcdef0123456789abcdef",
            "--workspace-scope",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect()
    }
    #[test]
    fn cas_updates_only_parent_status_and_prints_concise_receipt() {
        let mut bridge = Mock {
            calls: vec![],
            finished: false,
            fail: false,
        };
        let out = run(&command(), &mut bridge, None);
        assert_eq!(out.exit_code, 0);
        assert_eq!(bridge.calls.len(), 4);
        assert_eq!(bridge.calls[1].1["requestId"], "stable:todo:1");
        assert_eq!(bridge.calls[1].1["input"]["expectedRevision"], 7);
        assert_eq!(
            bridge.calls[1].1["input"]["changes"],
            json!([{"change":"status","status":"finished"}])
        );
        assert!(out.stdout.contains("operationId=op1 revision=8"));
        assert!(!out.stdout.contains("snapshot"));
    }
    #[test]
    fn skips_desired_status_without_update() {
        let mut bridge = Mock {
            calls: vec![],
            finished: true,
            fail: false,
        };
        let out = run(&command(), &mut bridge, None);
        assert_eq!(out.exit_code, 0);
        assert_eq!(bridge.calls.len(), 2);
        assert!(bridge.calls.iter().all(|c| c.0 == "todo.get"));
    }
    #[test]
    fn cas_failure_stops_batch_and_retains_recovery_baseline() {
        let mut bridge = Mock {
            calls: vec![],
            finished: false,
            fail: true,
        };
        let out = run(&command(), &mut bridge, None);
        assert_eq!(out.exit_code, 5);
        assert_eq!(bridge.calls.len(), 2);
        assert!(out.stderr.contains("Base revision: 7"));
        assert!(out.stderr.contains("index 1, todo 1"));
    }
    #[test]
    fn derived_ids_are_validated_before_connecting() {
        let mut o = options(&["1", "2", "--request-id", "x"]);
        o.request_id = Some("x".repeat(122));
        assert!(targets(&o).is_err());
    }
}
