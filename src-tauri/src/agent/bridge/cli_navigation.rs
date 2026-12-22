//! Read-only navigation shortcuts retain native validation and bridge authority.
use super::*;

pub(super) const USAGES: &str = "  mind record versions list ID [--cursor BEFORE] [--limit N]\n  mind record versions get ID VERSION_ID\n  mind record versions compare ID BEFORE AFTER [--cursor CURSOR]\n  mind operation get ID\n  mind operation list [--project ID | --workspace-scope] [--cursor CURSOR] [--limit N]\n  mind knowledge search QUERY [--kind topic,decision] [--cursor CURSOR] [--limit N]\n  mind knowledge get NODE_ID [--view summary|outline|content] [--sections ID,ID] [--version N] [--cursor CURSOR]\n  mind context overview get [--sections profile,actions] [--item-ids ID,ID] [--version N] [--cursor CURSOR]\n";

fn check(command: &str, options: &Options) -> AgentResult<()> {
    for flag in &options.flags {
        let allowed = matches!(
            flag.as_str(),
            "--workspace" | "--connection" | "--json" | "--format" | "--request-id"
        ) || (matches!(flag.as_str(), "--project" | "--workspace-scope")
            && command != "operation.get")
            || options.extra.contains_key(flag)
            || (flag == "--version" && matches!(command, "knowledge.get" | "context.overview.get"))
            || (flag == "--kind" && command == "knowledge.search")
            || (flag == "--budget-chars" && command != "operation.get")
            || (flag == "--cursor" && !matches!(command, "operation.get" | "record.versions.get"))
            || (flag == "--limit"
                && matches!(
                    command,
                    "operation.list" | "record.versions.list" | "knowledge.search"
                ));
        if !allowed {
            return Err(AgentError::new(
                ErrorCode::InvalidArgument,
                format!("{command} does not accept {flag}"),
            ));
        }
    }
    if let Some(format) = options.format.as_deref() {
        if format != "json"
            && (options.json
                || command != "knowledge.search"
                || !matches!(format, "text" | "plain"))
        {
            return Err(invalid(
                "Use --format json, or text/plain for knowledge search",
            ));
        }
    }
    Ok(())
}

fn params(command: &str, o: &Options, binding: Option<&WorkspaceBinding>) -> AgentResult<Value> {
    let n = match command {
        "record.versions.compare" => 3,
        "record.versions.get" => 2,
        "context.overview.get" | "operation.list" => 0,
        _ => 1,
    };
    if o.positionals.len() != n {
        return Err(invalid(
            "Wrong number of positional arguments; see mind --help",
        ));
    }
    let mut p = if command == "operation.get" {
        json!({})
    } else if command.starts_with("record.") {
        let id = cli_convenience::object_id(o, Some(&o.positionals[0]))?;
        json!({"object":{"workspaceId":binding.ok_or_else(||invalid("Missing workspace binding"))?.workspace_id,"scope":scoped(o)?,"kind":"record","id":id.to_string()}})
    } else {
        json!({"scope":scoped(o)?})
    };
    match command {
        "operation.get" => p["operationId"] = json!(o.positionals[0]),
        "knowledge.search" => {
            p["query"] = json!(o.positionals[0]);
            if let Some(kinds) = o.kind.as_deref() {
                p["kinds"] = json!(cli_fields::csv(kinds, 3)?);
            }
        }
        "context.overview.get" => {
            if let Some(s) = o.field("--sections") {
                p["sections"] = json!(cli_fields::csv(s, 5)?);
            }
            if let Some(s) = o.field("--item-ids") {
                p["itemIds"] = json!(cli_fields::csv(s, 100)?);
            }
        }
        "knowledge.get" => {
            p["nodeId"] = json!(o.positionals[0]);
            let sections = o.field("--sections");
            let view = o.field("--view").unwrap_or(if sections.is_some() {
                "content"
            } else {
                "summary"
            });
            if let Some(s) = sections {
                if view != "content" {
                    return Err(invalid("Knowledge sections require --view content"));
                }
                p["sectionIds"] = json!(cli_fields::csv(s, 20)?);
            }
            p["view"] = json!(view);
        }
        "record.versions.get" => p["versionId"] = json!(o.positionals[1]),
        "record.versions.compare" => {
            p["beforeVersionId"] = json!(o.positionals[1]);
            p["afterVersionId"] = json!(o.positionals[2]);
        }
        _ => {}
    }
    if let Some(version) = o.version_id.as_deref() {
        p["version"] = json!(version
            .parse::<u64>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or_else(|| invalid("Use a positive snapshot version"))?);
    }
    if let Some(cursor) = &o.cursor {
        p["cursor"] = if command == "record.versions.list" {
            json!(cursor
                .parse::<u64>()
                .map_err(|_| invalid("Version cursor must be an unsigned integer"))?)
        } else {
            json!(cursor)
        };
    }
    if let Some(limit) = o.limit {
        p["limit"] = json!(limit);
    }
    if let Some(budget) = o.budget_chars {
        p["budgetChars"] = json!(budget);
    }
    registry::validate(command, &p)?;
    Ok(p)
}

pub(super) fn run(command: &str, mut options: Options, bridge: &mut impl CliBridge) -> CliOutput {
    let rid = options.request_id.clone().unwrap_or_else(request_id);
    let human =
        !options.json && options.format.as_deref() != Some("json") && command == "knowledge.search";
    let result = (|| {
        check(command, &options)?;
        cli_convenience::environment(
            &mut options,
            if command == "operation.get" {
                "operation.get"
            } else {
                "context.get"
            },
            |name| std::env::var(name).ok(),
        )?;
        let (workspace, connection) = required_connection(&options)?;
        let binding = if command.starts_with("record.") {
            Some(bridge.binding(workspace, connection, &rid)?)
        } else {
            None
        };
        let p = params(command, &options, binding.as_ref())?;
        bridge.call(workspace, connection, command, p, &rid)
    })();
    if human {
        if options.format.as_deref() == Some("plain") {
            cli_presentation::response_plain(command, result)
        } else {
            cli_presentation::response(command, result)
        }
    } else {
        response(rid, result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn summary_and_native_cursor_shapes() {
        let mut o = Options {
            workspace_scope: true,
            positionals: vec!["node:topic".into()],
            ..Options::default()
        };
        assert_eq!(
            params("knowledge.get", &o, None).unwrap()["view"],
            "summary"
        );
        o.positionals = vec!["4".into()];
        o.cursor = Some("12".into());
        let b = WorkspaceBinding {
            workspace_id: "w".into(),
            generation: "g".into(),
        };
        assert_eq!(
            params("record.versions.list", &o, Some(&b)).unwrap()["cursor"],
            12
        );
        o.cursor = Some("opaque".into());
        assert!(params("record.versions.list", &o, Some(&b)).is_err());
    }
    #[test]
    fn rejects_flags_and_missing_scope() {
        let mut o = Options::default();
        o.flags.insert("--all".into());
        assert!(check("knowledge.search", &o).is_err());
        assert!(params("operation.list", &Options::default(), None).is_err());
    }
}
