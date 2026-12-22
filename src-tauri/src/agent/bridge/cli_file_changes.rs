//! File shortcuts preserve explicit native version/hash CAS.
use super::*;
pub(super) const USAGES: &str = "  mind file patch ID (--old TEXT --new TEXT [--occurrence N] | --old-text-file PATH --new-text-file PATH | --append TEXT | --body-file PATH|-) --expected-version N --expected-hash HASH --request-id RID\n  mind file restore ID VERSION_ID --expected-version N --expected-hash HASH --request-id RID\n  mind file content status STAGED_ID\n  mind file create --name NAME --staged-id STAGED_ID --request-id RID\n  mind file update ID --staged-id STAGED_ID --expected-version N --expected-hash HASH --request-id RID\n";
fn build(command: &str, o: &Options) -> AgentResult<Value> {
    for flag in &o.flags {
        let common = matches!(
            flag.as_str(),
            "--workspace" | "--connection" | "--json" | "--request-id"
        );
        let write = command != "file.content.status"
            && matches!(flag.as_str(), "--project" | "--workspace-scope")
            || (matches!(
                command,
                "file.patch" | "file.version.restore" | "file.update"
            ) && matches!(flag.as_str(), "--expected-version" | "--expected-hash"))
            || (matches!(command, "file.create" | "file.update") && flag == "--staged-id")
            || (command == "file.create" && flag == "--name");
        let patch = command == "file.patch"
            && matches!(
                flag.as_str(),
                "--old"
                    | "--new"
                    | "--old-text-file"
                    | "--new-text-file"
                    | "--append"
                    | "--body-file"
                    | "--occurrence"
            );
        if !(common || write || patch) {
            return Err(invalid("Unsupported option for File command"));
        }
    }
    let count = match command {
        "file.create" => 0,
        "file.version.restore" => 2,
        _ => 1,
    };
    if o.positionals.len() != count {
        return Err(invalid("Wrong number of File positional arguments"));
    }
    let stage = if command == "file.content.status" {
        Some(o.positionals[0].as_str())
    } else {
        o.field("--staged-id")
    };
    if stage.is_some_and(|s| !crate::file_content::valid_stage_id(s)) {
        return Err(invalid("Expected a 32-character staged content ID"));
    }
    if command == "file.content.status" {
        return Ok(json!({"stagedContentId":stage}));
    }
    let rid = stable_request_id(o)?;
    if command == "file.create" {
        let project = crate::db::file_scope::owner(&scoped(o)?);
        let name = o
            .name
            .as_deref()
            .ok_or_else(|| invalid("Use --name with file create"))?;
        return Ok(
            json!({"requestId":rid,"input":{"projectId":project,"safeName":name,"stagedContentId":stage}}),
        );
    }
    let version = o
        .expected_version
        .filter(|v| *v > 0)
        .ok_or_else(|| invalid("--expected-version must be positive"))?;
    let hash = o
        .expected_hash
        .as_deref()
        .filter(|h| crate::db::file_versions::valid_hash(h))
        .ok_or_else(|| invalid("--expected-hash requires sha256: and 64 lowercase hex digits"))?;
    let id = cli_convenience::object_id(o, Some(&o.positionals[0]))?;
    let mut input = json!({"object":{"scope":scoped(o)?,"kind":"file","id":id.to_string()},"expectedVersionNumber":version,"expectedContentHash":hash});
    if command == "file.update" {
        input["stagedContentId"] = json!(stage);
    } else if command == "file.version.restore" {
        if !crate::file_version_restore::valid_version_id(&o.positionals[1]) {
            return Err(invalid("Use the version ID from file versions list"));
        }
        input["versionId"] = json!(o.positionals[1]);
    } else {
        let values = |key: &str| o.extra.get(key).cloned().unwrap_or_default();
        let old = values("--old");
        let new = values("--new");
        let append = values("--append");
        let occ = values("--occurrence");
        if append.len() > 1 || occ.len() > 1 {
            return Err(invalid("--append and --occurrence accept one value"));
        }
        let occurrence = occ
            .first()
            .map(|v| {
                v.parse::<u32>()
                    .ok()
                    .filter(|v| *v > 0)
                    .ok_or_else(|| invalid("--occurrence must be positive"))
            })
            .transpose()?;
        let files = o.old_text_file.is_some() || o.new_text_file.is_some();
        let append_mode = !append.is_empty() || o.body_file.is_some();
        if usize::from(!old.is_empty() || !new.is_empty())
            + usize::from(files)
            + usize::from(append_mode)
            != 1
        {
            return Err(invalid(
                "Choose replacements, replacement files, or append exclusively",
            ));
        }
        if append_mode {
            if occurrence.is_some() || (!append.is_empty() && o.body_file.is_some()) {
                return Err(invalid("Append accepts one text input and no occurrence"));
            }
            input["appendText"] = json!(if let Some(path) = &o.body_file {
                read_text_file(path, "--body-file")?
            } else {
                append[0].clone()
            });
        } else {
            let (old, new) = if files {
                let a = o
                    .old_text_file
                    .as_deref()
                    .ok_or_else(|| invalid("Both replacement files are required"))?;
                let b = o
                    .new_text_file
                    .as_deref()
                    .ok_or_else(|| invalid("Both replacement files are required"))?;
                if a == "-" && b == "-" {
                    return Err(invalid("Only one input may read stdin"));
                }
                (
                    vec![read_text_file(a, "--old-text-file")?],
                    vec![read_text_file(b, "--new-text-file")?],
                )
            } else {
                (old, new)
            };
            if old.is_empty()
                || old.len() != new.len()
                || old.len() > 100
                || old.iter().any(String::is_empty)
            {
                return Err(invalid(
                    "Supply 1–100 paired nonempty --old targets and --new values",
                ));
            }
            if occurrence.is_some() && old.len() != 1 {
                return Err(invalid("--occurrence requires exactly one replacement"));
            }
            input["edits"] = json!(old
                .into_iter()
                .zip(new)
                .map(|(a, b)| json!({"oldText":a,"newText":b,"occurrence":occurrence}))
                .collect::<Vec<_>>());
        }
    }
    Ok(json!({"requestId":rid,"input":input}))
}
pub(super) fn run(command: &str, mut options: Options, bridge: &mut impl CliBridge) -> CliOutput {
    let rid = options.request_id.clone().unwrap_or_else(request_id);
    let result = (|| {
        cli_convenience::environment(&mut options, "context.get", |name| std::env::var(name).ok())?;
        let mut params = build(command, &options)?;
        let (workspace, connection) = required_connection(&options)?;
        if !matches!(command, "file.content.status" | "file.create") {
            params["input"]["object"]["workspaceId"] =
                json!(bridge.binding(workspace, connection, &rid)?.workspace_id);
        }
        let params = bounded_generated_params(params)?;
        registry::validate(command, &params)?;
        bridge.call(workspace, connection, command, params, &rid)
    })();
    response(rid, result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn status_needs_exactly_one_id() {
        let mut o = Options::default();
        assert!(build("file.content.status", &o).is_err());
        o.positionals.push("a".repeat(32));
        assert_eq!(
            build("file.content.status", &o).unwrap(),
            json!({"stagedContentId":"a".repeat(32)})
        );
        o.flags.insert("--expected-hash".into());
        assert!(build("file.content.status", &o).is_err());
    }
    #[test]
    fn destructive_requires_explicit_cas() {
        let o = Options {
            positionals: vec!["1".into(), "v1".into()],
            request_id: Some("r".into()),
            ..Options::default()
        };
        assert!(build("file.version.restore", &o).is_err());
    }
}
