//! Native block edits without a handwritten patch envelope.
use super::super::record_writes::strip_identity;
use super::*;
pub(super) const USAGES: &str = "  mind record patch ID --base-revision N (--replace-block ID | --delete-block ID... | --insert-after ID | --append-block | --append-inline ID) [--body TEXT | --body-file PATH|-] [--block-type paragraph|heading|codeBlock|horizontalRule] [--block-hash HASH] [--parent-block ID --position start|end] (--dry-run | --request-id RID)\n";
fn one<'a>(o: &'a Options, key: &str) -> AgentResult<Option<&'a str>> {
    match o.extra.get(key) {
        None => Ok(None),
        Some(v) if v.len() == 1 => Ok(Some(&v[0])),
        _ => Err(invalid("This block option may only occur once")),
    }
}
fn node(kind: &str, text: String) -> AgentResult<Value> {
    let mut value =
        match kind {
            "paragraph" | "codeBlock" => json!({"type":kind}),
            "heading" => json!({"type":"heading","attrs":{"level":1}}),
            "horizontalRule" if text.is_empty() => json!({"type":kind}),
            _ => return Err(invalid(
                "Supported block types: paragraph, heading (level 1), codeBlock, horizontalRule",
            )),
        };
    if !text.is_empty() {
        value["content"] = json!([{"type":"text","text":text}]);
    }
    Ok(value)
}
fn prepare(
    mut options: Options,
    bridge: &mut impl CliBridge,
    rid: &str,
) -> AgentResult<(Options, Value)> {
    for flag in &options.flags {
        if !matches!(
            flag.as_str(),
            "--workspace"
                | "--connection"
                | "--project"
                | "--workspace-scope"
                | "--request-id"
                | "--base-revision"
                | "--budget-chars"
                | "--dry-run"
                | "--json"
                | "--body"
                | "--body-file"
                | "--replace-block"
                | "--delete-block"
                | "--insert-after"
                | "--append-block"
                | "--append-inline"
                | "--block-hash"
                | "--block-type"
                | "--parent-block"
                | "--position"
                | "--copy-block"
                | "--heading-level"
                | "--code-language"
                | "--markdown"
                | "--markdown-file"
        ) {
            return Err(invalid("Unsupported option for native block patch"));
        }
    }
    if options.positionals.len() != 1 {
        return Err(invalid("Specify exactly one record ID"));
    }
    let actions = [
        "--replace-block",
        "--delete-block",
        "--insert-after",
        "--append-block",
        "--append-inline",
    ];
    let selected: Vec<_> = actions
        .into_iter()
        .filter(|k| options.extra.contains_key(*k))
        .collect();
    if selected.len() != 1 {
        return Err(invalid("Specify exactly one block operation"));
    }
    let action = selected[0];
    let targets = options.extra[action].clone();
    if action != "--delete-block" && targets.len() != 1 {
        return Err(invalid("Only --delete-block may repeat"));
    }
    if targets.len() > 100
        || targets
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len()
            != targets.len()
    {
        return Err(invalid("Use at most 100 distinct block IDs"));
    }
    let hash = one(&options, "--block-hash")?.map(str::to_owned);
    let kind = one(&options, "--block-type")?
        .unwrap_or("paragraph")
        .to_owned();
    let parent = one(&options, "--parent-block")?.map(str::to_owned);
    let position = one(&options, "--position")?.map(str::to_owned);
    if position
        .as_deref()
        .is_some_and(|v| !matches!(v, "start" | "end"))
    {
        return Err(invalid("--position must be start or end"));
    }
    if action != "--append-block" && (parent.is_some() || position.is_some()) {
        return Err(invalid("Parent and position require --append-block"));
    }
    if hash.is_some()
        && (targets.len() != 1 || matches!(action, "--insert-after" | "--append-block"))
    {
        return Err(invalid(
            "--block-hash requires a single replace, delete or inline operation",
        ));
    }
    if matches!(action, "--delete-block" | "--append-inline")
        && options.extra.contains_key("--block-type")
    {
        return Err(invalid("--block-type requires a block-producing operation"));
    }
    if action == "--delete-block" && (options.body.is_some() || options.body_file.is_some()) {
        return Err(invalid("Delete does not accept body text"));
    }
    let copy = one(&options, "--copy-block")?.map(str::to_owned);
    let markdown =
        options.extra.contains_key("--markdown") || options.extra.contains_key("--markdown-file");
    let producing = matches!(
        action,
        "--replace-block" | "--insert-after" | "--append-block"
    );
    if (copy.is_some()
        || markdown
        || options.extra.contains_key("--heading-level")
        || options.extra.contains_key("--code-language"))
        && !producing
    {
        return Err(invalid(
            "Structured content requires a block-producing operation",
        ));
    }
    if (copy.is_some() || markdown)
        && (options.body.is_some()
            || options.body_file.is_some()
            || options.extra.contains_key("--block-type")
            || options.extra.contains_key("--heading-level")
            || options.extra.contains_key("--code-language"))
        || copy.is_some() && markdown
    {
        return Err(invalid("Choose exactly one content source"));
    }
    let text = if copy.is_some()
        || markdown
        || action == "--delete-block"
        || kind == "horizontalRule" && options.body.is_none() && options.body_file.is_none()
    {
        String::new()
    } else {
        options.read_body()?
    };
    let block = if producing && copy.is_none() && !markdown {
        Some({
            let mut value = node(&kind, text.clone())?;
            if let Some(level) = one(&options, "--heading-level")? {
                let level = level
                    .parse::<u8>()
                    .ok()
                    .filter(|v| (1..=6).contains(v))
                    .ok_or_else(|| invalid("Heading level must be 1–6"))?;
                if kind != "heading" {
                    return Err(invalid("--heading-level requires heading"));
                }
                value["attrs"]["level"] = json!(level);
            }
            if let Some(language) = one(&options, "--code-language")? {
                if kind != "codeBlock" {
                    return Err(invalid("--code-language requires codeBlock"));
                }
                value["attrs"] = json!({"language":language});
            }
            value
        })
    } else {
        None
    };
    let revision = options
        .base_revision
        .filter(|v| *v > 0)
        .ok_or_else(|| invalid("--base-revision must be positive"))?;
    if !options.dry_run {
        stable_request_id(&options)?;
        if options.budget_chars.is_some() {
            return Err(invalid("--budget-chars requires --dry-run"));
        }
    }
    let id = cli_convenience::object_id(&options, Some(&options.positionals[0]))?;
    cli_convenience::environment(&mut options, "record.get", |k| std::env::var(k).ok())?;
    let (workspace, connection) = required_connection(&options)?;
    let scope = scoped(&options)?;
    let binding = bridge.binding(workspace, connection, rid)?;
    let object = json!({"workspaceId":binding.workspace_id,"scope":scope,"kind":"record","id":id.to_string()});
    let blocks = if let Some(source) = copy {
        let (record, block_id) = source
            .split_once(':')
            .ok_or_else(|| invalid("--copy-block requires RECORD_ID:BLOCK_ID"))?;
        let source_id = cli_convenience::object_id(&options, Some(record))?;
        let mut source_object = object.clone();
        source_object["id"] = json!(source_id.to_string());
        let params = json!({"object":source_object,"blockId":block_id,"budgetChars":12000});
        registry::validate("record.blocks.get", &params)?;
        let page = bridge.call(workspace, connection, "record.blocks.get", params, rid)?;
        if page["record"] != source_object {
            return Err(invalid("Copy source identity mismatch"));
        }
        let mut node = page["items"]
            .as_array()
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item["node"]["attrs"]["blockId"] == block_id)
            })
            .map(|item| item["node"].clone())
            .ok_or_else(|| invalid("Copy source block missing"))?;
        strip_identity(&mut node);
        vec![node]
    } else if markdown {
        super::markdown_blocks(&options, bridge, rid)?
    } else {
        block.into_iter().collect()
    };
    if producing && blocks.is_empty() || action == "--replace-block" && blocks.len() != 1 {
        return Err(invalid(
            "Replace requires exactly one block; insert requires nonempty blocks",
        ));
    }
    let mut operations = Vec::new();
    for target in targets {
        let expected = if matches!(
            action,
            "--replace-block" | "--delete-block" | "--append-inline"
        ) {
            if let Some(h) = &hash {
                h.clone()
            } else {
                let p = json!({"object":object,"revision":revision,"blockId":target,"budgetChars":12000});
                registry::validate("record.blocks.get", &p)?;
                let page = bridge.call(workspace, connection, "record.blocks.get", p, rid)?;
                if page["record"] != object || page["headRevision"] != revision {
                    return Err(invalid("Block read identity or revision mismatch"));
                }
                let items = page["items"]
                    .as_array()
                    .ok_or_else(|| invalid("Invalid block read response"))?;
                let item = items
                    .iter()
                    .find(|i| i["node"]["attrs"]["blockId"] == target)
                    .ok_or_else(|| invalid("Requested block missing from response"))?;
                item["tree"]
                    .as_array()
                    .and_then(|t| t.iter().find(|i| i["blockId"] == target))
                    .and_then(|i| i["blockHash"].as_str())
                    .filter(|h| !h.is_empty())
                    .ok_or_else(|| invalid("Requested block hash missing"))?
                    .to_owned()
            }
        } else {
            String::new()
        };
        operations.push(match action {
                "--replace-block"=>json!({"op":"replace","blockId":target,"expectedBlockHash":expected,"block":blocks[0]}),
                "--delete-block"=>json!({"op":"delete","blockId":target,"expectedBlockHash":expected}),
                "--append-inline"=>json!({"op":"append_inline","blockId":target,"expectedBlockHash":expected,"text":text}),
                "--insert-after"=>json!({"op":"insert_after","anchorBlockId":target,"blocks":blocks}),
                _ => json!({"op":"append","parentBlockId":parent,"blocks":blocks,"position":position.as_deref().unwrap_or("end")}),
            });
    }
    let params =
        json!({"record":object,"baseRevision":revision,"requestId":rid,"operations":operations});
    Ok((options, params))
}
fn execute(
    options: Options,
    mut params: Value,
    bridge: &mut impl CliBridge,
    rid: &str,
) -> AgentResult<Value> {
    let method = if options.dry_run {
        params = preview_patch_params(params, options.budget_chars)?;
        "record.patch.preview"
    } else {
        "record.patch"
    };
    let params = bounded_generated_params(params)?;
    registry::validate(method, &params)?;
    let (workspace, connection) = required_connection(&options)?;
    bridge.call(workspace, connection, method, params, rid)
}
pub(super) fn run(options: Options, bridge: &mut impl CliBridge) -> CliOutput {
    let rid = options.request_id.clone().unwrap_or_else(request_id);
    let result = prepare(options, bridge, &rid).and_then(|(o, p)| execute(o, p, bridge, &rid));
    response(rid, result)
}
// Parse each operation with the same grammar as a standalone patch, then share
// the connection and baseline. A later clause must never redirect an earlier one.
fn shared<T: Clone + Eq>(
    clauses: &[Options],
    field: impl Fn(&Options) -> Option<&T>,
) -> AgentResult<Option<T>> {
    let mut values = clauses.iter().filter_map(field);
    let first = values.next();
    if values.any(|value| Some(value) != first) {
        return Err(invalid("Conflicting common options across clauses"));
    }
    Ok(first.cloned())
}

fn parse_clauses(args: &[String]) -> AgentResult<Vec<Options>> {
    let mut clauses = args
        .split(|s| s == "--then")
        .map(|args| super::parse_command_options(args, false, "record.patch"))
        .collect::<AgentResult<Vec<_>>>()?;
    if clauses.len() > 100
        || clauses[0].positionals.len() != 1
        || clauses[1..].iter().any(|o| !o.positionals.is_empty())
    {
        return Err(invalid(
            "Provide one record ID in the first clause and at most 100 operations",
        ));
    }
    let record = clauses[0].positionals.clone();
    let workspace = shared(&clauses, |o| o.workspace.as_ref())?;
    let connection = shared(&clauses, |o| o.connection.as_ref())?;
    let project = shared(&clauses, |o| o.project.as_ref())?;
    let revision = shared(&clauses, |o| o.base_revision.as_ref())?;
    let budget = shared(&clauses, |o| o.budget_chars.as_ref())?;
    let request = shared(&clauses, |o| o.request_id.as_ref())?;
    let workspace_scope = clauses.iter().any(|o| o.workspace_scope);
    let dry_run = clauses.iter().any(|o| o.dry_run);
    let mut stdin = 0;
    let mut targets = std::collections::HashSet::new();
    for o in &mut clauses {
        o.positionals = record.clone();
        o.workspace = workspace.clone();
        o.connection = connection.clone();
        o.project = project;
        o.workspace_scope = workspace_scope;
        o.base_revision = revision;
        o.budget_chars = budget;
        o.request_id = request.clone();
        o.dry_run = dry_run;
        if o.format.as_deref() == Some("json") {
            o.flags.remove("--format");
        }
        if o.body.is_some() && o.body_file.is_some() {
            return Err(invalid("Choose --body or --body-file"));
        }
        if o.body_file.as_deref() == Some("-") || o.field("--markdown-file") == Some("-") {
            stdin += 1;
        }
        let before = targets.len();
        for key in [
            "--replace-block",
            "--delete-block",
            "--append-inline",
            "--insert-after",
            "--append-block",
        ] {
            for id in o.extra.get(key).into_iter().flatten() {
                let target = if key == "--append-block" {
                    o.field("--parent-block")
                } else {
                    Some(id.as_str())
                };
                if !targets.insert(target.map(str::to_owned)) {
                    return Err(invalid(
                        "Target each block, insertion anchor or append parent only once",
                    ));
                }
            }
        }
        if before == targets.len() {
            return Err(invalid("Missing operation in patch clause"));
        }
    }
    if stdin > 1 || targets.len() > 100 {
        return Err(invalid(
            "Use at most 100 operations and one standard input source",
        ));
    }
    Ok(clauses)
}

pub(super) fn mixed(args: &[String], bridge: &mut impl CliBridge) -> CliOutput {
    let mut rid = request_id();
    let result = (|| {
        let clauses = parse_clauses(args)?;
        if let Some(id) = &clauses[0].request_id {
            rid = id.clone();
        }
        let mut iter = clauses.into_iter();
        let (options, mut envelope) = prepare(iter.next().unwrap(), bridge, &rid)?;
        let mut bytes = 0;
        let operations = envelope["operations"].as_array_mut().unwrap();
        for clause in iter {
            let (_, mut params) = prepare(clause, bridge, &rid)?;
            let additional = params["operations"].as_array_mut().unwrap();
            bytes += serde_json::to_vec(additional)
                .expect("operations JSON")
                .len() as u64
                - 1;
            if bytes > MAX_INPUT_BYTES {
                return Err(invalid("Generated input exceeds 2 MiB"));
            }
            operations.append(additional);
        }
        execute(options, envelope, bridge, &rid)
    })();
    response(rid, result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn copied_identity_is_removed_recursively() {
        let mut copied = json!({"type":"blockquote","attrs":{"blockId":"outer","custom":"kept"},"content":[{"type":"paragraph","attrs":{"blockId":"inner"},"content":[{"type":"text","text":"kept"}]}]});
        strip_identity(&mut copied);
        assert!(copied["attrs"].get("blockId").is_none());
        assert!(copied["content"][0]["attrs"].get("blockId").is_none());
        assert_eq!(copied["attrs"]["custom"], "kept");
        assert_eq!(copied["content"][0]["content"][0]["text"], "kept");
    }
    #[test]
    fn native_nodes() {
        assert_eq!(
            node("heading", "Title".into()).unwrap()["attrs"]["level"],
            1
        );
        assert!(node("horizontalRule", "text".into()).is_err());
        assert!(node("unknown", String::new()).is_err());
        assert!(node("paragraph", String::new())
            .unwrap()
            .get("content")
            .is_none());
    }
}
