//! Native block edits without a handwritten patch envelope.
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
pub(super) fn run(mut options: Options, bridge: &mut impl CliBridge) -> CliOutput {
    let rid = options.request_id.clone().unwrap_or_else(request_id);
    let result = (|| {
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
        let text = if action == "--delete-block" {
            String::new()
        } else if kind == "horizontalRule" && options.body.is_none() && options.body_file.is_none()
        {
            String::new()
        } else {
            options.read_body()?
        };
        let block = if matches!(
            action,
            "--replace-block" | "--insert-after" | "--append-block"
        ) {
            Some(node(&kind, text.clone())?)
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
        let binding = bridge.binding(workspace, connection, &rid)?;
        let object = json!({"workspaceId":binding.workspace_id,"scope":scoped(&options)?,"kind":"record","id":id.to_string()});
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
                    let page = bridge.call(workspace, connection, "record.blocks.get", p, &rid)?;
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
                "--replace-block"=>json!({"op":"replace","blockId":target,"expectedBlockHash":expected,"block":block}),
                "--delete-block"=>json!({"op":"delete","blockId":target,"expectedBlockHash":expected}),
                "--append-inline"=>json!({"op":"append_inline","blockId":target,"expectedBlockHash":expected,"text":text}),
                "--insert-after"=>json!({"op":"insert_after","anchorBlockId":target,"blocks":[block]}),
                _ => json!({"op":"append","parentBlockId":parent,"blocks":[block],"position":position.as_deref().unwrap_or("end")}),
            });
        }
        let mut params = json!({"record":object,"baseRevision":revision,"requestId":rid,"operations":operations});
        let method = if options.dry_run {
            params = preview_patch_params(params, options.budget_chars)?;
            "record.patch.preview"
        } else {
            "record.patch"
        };
        let params = bounded_generated_params(params)?;
        registry::validate(method, &params)?;
        bridge.call(workspace, connection, method, params, &rid)
    })();
    response(rid, result)
}
#[cfg(test)]
mod tests {
    use super::*;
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
