//! Bounded native File history, source and verified download shortcuts.
use super::*;
use std::fmt::Write;

pub(super) const USAGES: &str = "  mind file update ID --source-file PATH --expected-version N --expected-hash HASH --request-id RID\n  mind file versions list ID [--limit N --cursor N]\n  mind file versions get ID VERSION_ID\n  mind file source read ID [--version N --expected-hash HASH --cursor TOKEN --budget-chars N]\n  mind file download ID --out PATH [--version N --expected-hash HASH]\n";
fn malformed() -> AgentError {
    AgentError::new(
        ErrorCode::RuntimeIncompatible,
        "File response does not match the requested identity/version/hash",
    )
}
pub(super) fn run(command: &str, mut options: Options, bridge: &mut impl CliBridge) -> CliOutput {
    if options.format.as_deref() == Some("json") {
        options.json = true;
        options.flags.remove("--format");
    }
    let rid = options.request_id.clone().unwrap_or_else(request_id);
    let result = (|| -> AgentResult<Value> {
        let download = command == "file.bytes.read";
        for flag in &options.flags {
            let allowed = matches!(
                flag.as_str(),
                "--workspace"
                    | "--connection"
                    | "--project"
                    | "--workspace-scope"
                    | "--json"
                    | "--request-id"
            ) || match command {
                "file.versions.list" => matches!(flag.as_str(), "--limit" | "--cursor"),
                "file.versions.get" => false,
                "file.source.read" => matches!(
                    flag.as_str(),
                    "--version" | "--expected-hash" | "--cursor" | "--budget-chars"
                ),
                "file.bytes.read" => {
                    matches!(flag.as_str(), "--version" | "--expected-hash" | "--out")
                }
                _ => false,
            };
            if !allowed {
                return Err(AgentError::new(
                    ErrorCode::InvalidArgument,
                    format!("{command} does not accept {flag}"),
                ));
            }
        }
        if options.positionals.len() != if command == "file.versions.get" { 2 } else { 1 } {
            return Err(invalid(
                "Expected File ID (and VERSION_ID for versions get)",
            ));
        }
        let id = cli_convenience::object_id(&options, Some(&options.positionals[0]))?;
        let version = options
            .version_id
            .as_deref()
            .map(|s| {
                s.parse::<u32>()
                    .ok()
                    .filter(|n| *n > 0)
                    .ok_or_else(|| invalid("Invalid File version"))
            })
            .transpose()?;
        if command == "file.versions.list" && options.limit.is_some_and(|n| !(1..=100).contains(&n))
        {
            return Err(invalid("File version limit must be 1–100"));
        }
        let cursor = if command == "file.versions.list" {
            options
                .cursor
                .as_deref()
                .map(|s| {
                    s.parse::<u32>()
                        .ok()
                        .filter(|n| *n > 0)
                        .ok_or_else(|| invalid("Invalid version cursor"))
                })
                .transpose()?
        } else {
            None
        };
        if download && options.out.as_deref().is_none_or(str::is_empty) {
            return Err(invalid("--out is required"));
        }
        cli_convenience::environment(&mut options, "file.get", |name| std::env::var(name).ok())?;
        let scope = scoped(&options)?;
        let (workspace, connection) = required_connection(&options)?;
        let binding = bridge.binding(workspace, connection, &rid)?;
        let object = json!({"workspaceId":binding.workspace_id,"scope":scope,"kind":"file","id":id.to_string()});
        let mut call = |method: &str, params: Value| {
            registry::validate(method, &params)?;
            bridge.call(workspace, connection, method, params, &rid)
        };
        let mut params = json!({"object":object});
        if command == "file.versions.list" {
            params["limit"] = json!(options.limit.unwrap_or(20));
            params["cursor"] = json!(cursor);
        } else if command == "file.versions.get" {
            params["versionId"] = json!(options.positionals[1]);
        } else {
            let mut v = version;
            let mut hash = options.expected_hash.clone();
            if v.is_none() || hash.is_none() {
                // History is descending with an exclusive version-number cursor.
                // Seek directly to N even when hundreds of newer versions exist.
                let before = v.and_then(|n| n.checked_add(1));
                let page = call(
                    "file.versions.list",
                    json!({"object":object,"limit":1,"cursor":before}),
                )?;
                if page["object"] != object {
                    return Err(malformed());
                }
                if v.is_none() {
                    v = page["currentVersionNumber"]
                        .as_u64()
                        .and_then(|n| u32::try_from(n).ok())
                        .filter(|n| *n > 0);
                }
                if hash.is_none() {
                    hash = if page["currentVersionNumber"].as_u64() == v.map(u64::from) {
                        page["currentContentHash"].as_str().map(str::to_owned)
                    } else {
                        page["versions"]
                            .as_array()
                            .and_then(|rows| {
                                rows.iter()
                                    .find(|row| row["versionNumber"].as_u64() == v.map(u64::from))
                            })
                            .and_then(|row| row["contentHash"].as_str())
                            .map(str::to_owned)
                    };
                }
            }
            params["versionNumber"] = json!(v.ok_or_else(malformed)?);
            params["expectedContentHash"] = json!(hash.ok_or_else(|| invalid(
                "Version hash unavailable; supply --expected-hash from native history"
            ))?);
            if !download {
                params["cursor"] = json!(options.cursor);
                params["budgetChars"] = json!(options.budget_chars.unwrap_or(4000));
            }
        }
        let data = call(command, params.clone())?;
        if data["object"] != object {
            return Err(malformed());
        }
        if !matches!(command, "file.versions.list" | "file.versions.get")
            && (data["versionNumber"] != params["versionNumber"]
                || data["contentHash"] != params["expectedContentHash"])
        {
            return Err(malformed());
        }
        if command == "file.versions.get" && data["version"]["id"] != options.positionals[1] {
            return Err(malformed());
        }
        if command == "file.source.read" && !data["text"].is_string() {
            return Err(malformed());
        }
        if command == "file.versions.list" && !data["versions"].is_array() {
            return Err(malformed());
        }
        if download {
            cli_upload::save_download(data, options.out.as_deref().unwrap())
        } else {
            Ok(data)
        }
    })();
    if options.json || result.is_err() {
        return response(rid, result);
    }
    let data = result.unwrap();
    let mut stderr = String::new();
    let mut stdout = String::new();
    if command == "file.source.read" {
        stdout.push_str(data["text"].as_str().unwrap());
        writeln!(
            stderr,
            "v{} {}",
            data["versionNumber"],
            data["contentHash"].as_str().unwrap()
        )
        .unwrap();
    } else if command == "file.versions.list" {
        for row in data["versions"].as_array().unwrap() {
            let name = row["displayName"]
                .as_str()
                .or_else(|| row["name"].as_str())
                .unwrap_or_default();
            writeln!(
                stdout,
                "{}v{}\t{}\t{}\t{}",
                if row["isCurrent"] == true { "*" } else { "" },
                row["versionNumber"],
                row["id"].as_str().unwrap_or_default(),
                row["createdAt"].as_str().unwrap_or_default(),
                name.replace(['\n', '\r', '\t'], " ")
            )
            .unwrap();
        }
    } else {
        writeln!(stdout, "{data}").unwrap();
    }
    if let Some(cursor) = data.get("nextCursor").filter(|c| !c.is_null()) {
        writeln!(
            stderr,
            "More results: --cursor {}",
            cursor
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| cursor.to_string())
        )
        .unwrap();
    }
    CliOutput {
        stdout,
        stderr,
        exit_code: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Mock {
        calls: usize,
        wrong: bool,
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
            p: Value,
            _: &str,
        ) -> AgentResult<Value> {
            self.calls += 1;
            if method == "file.versions.list" {
                return Ok(
                    json!({"object":p["object"],"currentVersionNumber":2,"currentContentHash":format!("sha256:{}","a".repeat(64)),"versions":[]}),
                );
            }
            assert_eq!(p["versionNumber"], 2);
            Ok(
                json!({"object":p["object"],"versionNumber":if self.wrong {3}else{2},"contentHash":p["expectedContentHash"],"text":"source","nextCursor":null}),
            )
        }
    }
    fn options() -> Options {
        Options {
            workspace: Some("/tmp".into()),
            connection: Some("0123456789abcdef0123456789abcdef".into()),
            workspace_scope: true,
            positionals: vec!["1".into()],
            json: true,
            ..Options::default()
        }
    }
    #[test]
    fn source_pins_current_and_rejects_changed_response() {
        for wrong in [false, true] {
            let mut mock = Mock { calls: 0, wrong };
            let out = run("file.source.read", options(), &mut mock);
            assert_eq!(out.exit_code, if wrong { 3 } else { 0 }, "{}", out.stderr);
            assert_eq!(mock.calls, 2);
        }
    }
    #[test]
    fn unsupported_flags_fail_before_io() {
        let mut o = options();
        o.flags.insert("--body".into());
        let mut mock = Mock {
            calls: 0,
            wrong: false,
        };
        assert_eq!(run("file.source.read", o, &mut mock).exit_code, 2);
        assert_eq!(mock.calls, 0);
    }
}
