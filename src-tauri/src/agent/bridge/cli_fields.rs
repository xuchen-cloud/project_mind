//! Command-specific options for native DTO fields. Keep unrelated flags invalid.
use super::*;
pub(super) const USAGES: &str = r#"  mind record restore ID VERSION_ID --base-revision N --request-id RID
  mind operation undo ID --base-revision N --request-id RID
  mind operation restore-created CREATION_ID --base-revision N --request-id RID
  mind operation undo|restore-created ID@REVISION... --request-id RID
  mind record create --title TITLE --body MARKDOWN [--tag-ids 2,3] [--code-language LANG] (--dry-run | --request-id RID)
  mind record|todo|file list [--tag-ids 2,3]
  mind search TEXT [--include-history] [--select record:42,file:9]
  mind source read --kind KIND --id ID [--version N] [--block ID | --paragraphs A:B | --page P:START:END | --time-ms A:B] [--json]
  mind file get ID [--version N] [--paragraphs A:B | --page P:START:END]
  mind file preview ID [--version N] [--paragraphs A:B | --page P:START:END]"#;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Field {
    Switch,
    Value,
    Repeated,
}
pub(super) fn field(command: &str, flag: &str) -> Option<Field> {
    use Field::*;
    Some(match (command, flag) {
        ("file.patch", "--old" | "--new")
        | ("record.patch", "--delete-block")
        | ("todo.create" | "todo.update", "--add-child") => Repeated,
        ("file.create" | "file.update", "--staged-id") => Value,
        ("file.patch", "--occurrence" | "--append") => Value,
        ("record.patch", "--append-block")
        | ("todo.update", "--clear-tags" | "--clear-due" | "--clear-child-due")
        | ("schedule.create" | "schedule.update", "--paused" | "--enabled")
        | ("search" | "source.search" | "record.query" | "file.query", "--include-history") => {
            Switch
        }
        (
            "record.patch",
            "--replace-block" | "--insert-after" | "--append-inline" | "--block-hash"
            | "--block-type" | "--parent-block" | "--position",
        )
        | ("todo.update", "--edit-child" | "--delete-child" | "--child-body" | "--child-status")
        | ("todo.update" | "todo.create", "--child-progress-date" | "--child-due-date")
        | (
            "record.create" | "todo.create" | "todo.update" | "todo.list" | "file.list"
            | "record.list",
            "--tag-ids",
        )
        | ("record.patch", "--copy-block" | "--heading-level")
        | ("record.create" | "record.patch", "--code-language")
        | ("record.patch" | "record.markdown.blocks", "--markdown" | "--markdown-file")
        | ("search" | "source.search" | "record.query" | "file.query", "--select")
        | ("knowledge.get", "--view")
        | ("knowledge.get" | "context.overview.get", "--sections")
        | ("context.overview.get", "--item-ids")
        | ("source.read", "--block" | "--time-ms")
        | ("source.read" | "file.get" | "file.preview", "--paragraphs" | "--page") => Value,
        _ => return None,
    })
}

impl Options {
    pub(super) fn field(&self, key: &str) -> Option<&str> {
        self.extra.get(key)?.first().map(String::as_str)
    }
}

pub(super) fn csv(raw: &str, max: usize) -> AgentResult<Vec<&str>> {
    let items = raw.split(',').map(str::trim).collect::<Vec<_>>();
    if items.len() > max || items.iter().any(|s| s.is_empty()) {
        return Err(AgentError::new(
            ErrorCode::InvalidArgument,
            format!("Supply 1–{max} comma-separated values"),
        ));
    }
    Ok(items)
}

pub(super) fn tag_ids(raw: &str, max: usize) -> AgentResult<Value> {
    let ids = csv(raw, max)?
        .into_iter()
        .map(|s| {
            s.parse::<i64>()
                .ok()
                .filter(|n| *n > 0)
                .ok_or_else(|| invalid("Tag IDs must be positive integers"))
        })
        .collect::<AgentResult<Vec<_>>>()?;
    if ids.iter().collect::<std::collections::HashSet<_>>().len() != ids.len() {
        return Err(invalid("Duplicate tag ID"));
    }
    Ok(json!(ids))
}

pub(super) fn search(
    o: &Options,
    params: &mut Value,
    binding: Option<&WorkspaceBinding>,
) -> AgentResult<()> {
    if o.flags.contains("--include-history") {
        params["includeHistory"] = json!(true);
    }
    if let Some(raw) = o.field("--select") {
        let workspace = &binding
            .ok_or_else(|| invalid("Search selection requires a binding"))?
            .workspace_id;
        let mut refs = vec![];
        for target in csv(raw, 50)? {
            let (kind, id) = target
                .split_once(':')
                .filter(|(_, id)| !id.is_empty())
                .ok_or_else(|| invalid("Use --select record:ID,file:ID to prioritize sources"))?;
            refs.push(json!({"workspaceId":workspace,"scope":params["scope"],"kind":kind,"id":id}));
        }
        params["selected"] = json!(refs);
    }
    Ok(())
}

pub(super) fn source(o: &Options, kind: &str, p: &mut Value) -> AgentResult<()> {
    if let Some(v) = &o.version_id {
        let version = v
            .parse::<u32>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or_else(|| invalid("Use a positive source version number"))?;
        let field = match kind {
            "record" => "recordVersion",
            "file" => "fileVersion",
            _ => return Err(invalid("Versioned reads require a Record or File")),
        };
        p["source"][field] = json!(version);
    }
    let mut locator = None;
    for key in ["--paragraphs", "--page", "--time-ms"] {
        let Some(raw) = o.field(key) else { continue };
        if locator.is_some() {
            return Err(invalid("Choose a single source range"));
        }
        let parts = raw
            .split(':')
            .map(|x| {
                x.parse::<u64>()
                    .map_err(|_| invalid("Range bounds must be unsigned integers"))
            })
            .collect::<AgentResult<Vec<_>>>()?;
        let range = match (key, parts.as_slice()) {
            ("--paragraphs", [start, end]) if !matches!(kind, "transcript" | "session_summary") && *start > 0 && start <= end => {
                json!({"kind":"paragraph","start":start,"end":end})
            }
            ("--page", [page, start, end]) if kind == "file" && *page > 0 && start < end => {
                json!({"kind":"page","page":page,"start":start,"end":end})
            }
            ("--time-ms", [start, end]) if kind == "transcript" && start < end => {
                json!({"kind":"time","startMs":start,"endMs":end})
            }
            _ => return Err(invalid("Use --paragraphs FIRST:LAST, File --page PAGE:START:END or transcript --time-ms START:END")),
        };
        locator = Some(range);
    }
    let block = o.field("--block");
    if block.is_some_and(|b| kind != "record" || b.is_empty()) {
        return Err(invalid("--block requires a Record and a block ID"));
    }
    if block.is_some() || locator.is_some() {
        p["view"] = json!("range");
        p["selection"] = json!({"blockId":block,"locator":locator});
    }
    Ok(())
}

pub(super) fn recover(
    command: &str,
    mut o: Options,
    bridge: &mut impl CliBridge,
    output: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let result = (|| {
        if o.flags.iter().any(|s| {
            !matches!(
                s.as_str(),
                "--workspace" | "--connection" | "--json" | "--request-id" | "--base-revision"
            )
        }) || o.positionals.len() > 100
            || (o.base_revision.is_some() && o.positionals.len() != 1)
        {
            return Err(invalid(
                "Use one operation ID with --base-revision N or 1–100 ID@REVISION pairs",
            ));
        }
        cli_convenience::environment(&mut o, "operation.get", |n| std::env::var(n).ok())?;
        let rid = stable_request_id(&o)?;
        let mut unique = std::collections::HashSet::new();
        let mut rows = vec![];
        for arg in &o.positionals {
            let (id, rev) = if let Some(n) = o.base_revision {
                (arg.as_str(), n)
            } else {
                let (id, s) = arg
                    .split_once('@')
                    .ok_or_else(|| invalid("Provide --base-revision N or ID@REVISION"))?;
                (
                    id,
                    s.parse::<u64>()
                        .map_err(|_| invalid("Invalid operation revision"))?,
                )
            };
            if rev == 0 || id.trim().is_empty() || id.contains('@') || !unique.insert(id) {
                return Err(invalid(
                    "Expected distinct operation IDs with positive revisions",
                ));
            }
            let input = if command == "operation.undo" {
                json!({"operationId":id,"expectedHeadRevision":rev})
            } else {
                json!({"creationOperationId":id,"expectedWithdrawalRevision":rev})
            };
            let key = if o.positionals.len() == 1 {
                rid.to_owned()
            } else {
                format!("{rid}:{}", rows.len() + 1)
            };
            rows.push(json!({"requestId":key,"input":input}));
        }
        Ok(rows)
    })();
    match result {
        Ok(rows) => cli_batch::writes(&o, command, rows, bridge, output),
        Err(e) => response(o.request_id.unwrap_or_else(request_id), Err(e)),
    }
}
