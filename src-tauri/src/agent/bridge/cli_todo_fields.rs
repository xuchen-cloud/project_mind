//! Native Todo field editing without hand-written JSON.
use super::*;
pub(super) const USAGES: &str = "  mind todo update ID... [--body TEXT|--body-file PATH] [--priority VALUE] [--due-date DATE|--clear-due] [--status VALUE] [--tag-ids 1,2|--clear-tags] [--base-revision N] --request-id RID\n  mind todo update ID (--add-child TEXT --child-progress-date DATE | --edit-child ID [--child-body TEXT] [--child-status VALUE] [--child-progress-date DATE] [--child-due-date DATE|--clear-child-due] | --delete-child ID) --request-id RID\n  mind todo create TEXT... [--tag-ids 1,2] [--add-child TEXT --child-progress-date DATE] --request-id RID\n";
fn positive(s: &str) -> AgentResult<i64> {
    s.parse::<i64>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| invalid("IDs must be positive integers"))
}
fn tags(o: &Options) -> AgentResult<Option<Value>> {
    if o.field("--tag-ids").is_some() && o.field("--clear-tags").is_some() {
        return Err(invalid("Choose --tag-ids or --clear-tags"));
    }
    if o.field("--clear-tags").is_some() {
        return Ok(Some(json!([])));
    }
    o.field("--tag-ids")
        .map(|s| cli_fields::tag_ids(s, 100))
        .transpose()
}
fn validate_fields(o: &Options) -> AgentResult<()> {
    use crate::agent::outputs::{TODO_PRIORITIES, TODO_STATUSES};
    if o.priority
        .as_deref()
        .is_some_and(|p| !TODO_PRIORITIES.contains(&p))
    {
        return Err(invalid("Unsupported Todo priority"));
    }
    for value in [
        o.filters.get("status").and_then(Value::as_str),
        o.field("--child-status"),
    ]
    .into_iter()
    .flatten()
    {
        if !TODO_STATUSES.contains(&value) {
            return Err(invalid("Use finished or unfinished"));
        }
    }
    for date in [
        o.due_date.as_deref(),
        o.field("--child-progress-date"),
        o.field("--child-due-date"),
    ]
    .into_iter()
    .flatten()
    {
        if date.len() != 10 || chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err() {
            return Err(invalid("Use valid YYYY-MM-DD dates"));
        }
    }
    for text in [o.body.as_deref(), o.field("--child-body")]
        .into_iter()
        .flatten()
        .chain(
            o.extra
                .get("--add-child")
                .into_iter()
                .flatten()
                .map(String::as_str),
        )
    {
        if text.trim().is_empty() || text.chars().count() > 12000 {
            return Err(invalid("Use nonempty Todo text up to 12000 characters"));
        }
    }
    Ok(())
}
fn new_children(o: &Options) -> AgentResult<Vec<Value>> {
    let Some(texts) = o.extra.get("--add-child") else {
        if o.field("--child-progress-date").is_some() || o.field("--child-due-date").is_some() {
            return Err(invalid("Child dates require --add-child or --edit-child"));
        }
        return Ok(Vec::new());
    };
    let progress = o
        .field("--child-progress-date")
        .ok_or_else(|| invalid("--child-progress-date required"))?;
    let due = o.field("--child-due-date");
    if texts.len() > 100 {
        return Err(invalid("At most 100 children"));
    }
    Ok(texts
        .iter()
        .map(|content| json!({"content":content,"progressDate":progress,"dueDate":due}))
        .collect())
}

fn changes(o: &Options, current: &Value) -> AgentResult<Vec<Value>> {
    let mut c = vec![];
    if o.body.is_some() || o.body_file.is_some() {
        c.push(json!({"change":"content","content":o.read_body()?}));
    }
    if let Some(p) = &o.priority {
        c.push(json!({"change":"priority","priority":p}));
    }
    if o.due_date.is_some() && o.field("--clear-due").is_some() {
        return Err(invalid("Choose --due-date or --clear-due"));
    }
    if o.due_date.is_some() || o.field("--clear-due").is_some() {
        c.push(json!({"change":"deadline","dueDate":o.due_date}));
    }
    if let Some(s) = o.filters.get("status") {
        c.push(json!({"change":"status","status":s}));
    }
    if let Some(t) = tags(o)? {
        c.push(json!({"change":"tags","tagIds":t}));
    }
    if o.field("--child-due-date").is_some() && o.field("--clear-child-due").is_some() {
        return Err(invalid("Choose child due date or clear"));
    }
    let adding = o.extra.contains_key("--add-child");
    let edit = o.field("--edit-child");
    let delete = o.field("--delete-child");
    if edit.is_some() && delete.is_some() {
        return Err(invalid("Choose edit or delete child"));
    }
    if (edit.is_some() || delete.is_some()) && adding {
        return Err(invalid("Child adds and edits must be separate commands"));
    }
    let has_child_fields = [
        "--child-body",
        "--child-progress-date",
        "--child-due-date",
        "--clear-child-due",
        "--child-status",
    ]
    .iter()
    .any(|k| o.field(k).is_some());
    if edit.is_some() && !has_child_fields {
        return Err(invalid("Supply fields to edit the child"));
    }
    if !adding && edit.is_none() && has_child_fields {
        return Err(invalid("Child fields require add or edit child"));
    }
    if adding {
        if o.field("--child-body").is_some()
            || o.field("--child-status").is_some()
            || o.field("--clear-child-due").is_some()
        {
            return Err(invalid("Child creation accepts text and dates only"));
        }
        for mut child in new_children(o)? {
            child["change"] = json!("child_create");
            c.push(child);
        }
    }
    if let Some(id) = edit {
        let id = positive(id)?;
        let child = current["snapshot"]["children"]
            .as_array()
            .and_then(|a| a.iter().find(|v| v["id"].as_i64() == Some(id)))
            .ok_or_else(|| invalid("Child absent from native snapshot"))?;
        let mut v = child.clone();
        for (flag, key) in [
            ("--child-body", "content"),
            ("--child-progress-date", "progressDate"),
            ("--child-due-date", "dueDate"),
            ("--child-status", "status"),
        ] {
            if let Some(s) = o.field(flag) {
                v[key] = json!(s);
            }
        }
        if o.field("--clear-child-due").is_some() {
            v["dueDate"] = Value::Null;
        }
        c.push(json!({"change":"child_update","childId":id,"content":v["content"],"progressDate":v["progressDate"],"dueDate":v["dueDate"],"status":v["status"]}));
    }
    if let Some(id) = delete {
        c.push(json!({"change":"child_delete","childId":positive(id)?}));
    }
    Ok(c)
}
pub(super) fn run(
    command: &str,
    mut options: Options,
    bridge: &mut impl CliBridge,
    output: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let prepared = (|| -> AgentResult<Vec<Value>> {
        for flag in &options.flags {
            if !matches!(
                flag.as_str(),
                "--workspace"
                    | "--connection"
                    | "--project"
                    | "--workspace-scope"
                    | "--request-id"
                    | "--json"
                    | "--body"
                    | "--body-file"
                    | "--priority"
                    | "--due-date"
                    | "--status"
                    | "--base-revision"
                    | "--tag-ids"
                    | "--clear-tags"
                    | "--clear-due"
                    | "--add-child"
                    | "--edit-child"
                    | "--delete-child"
                    | "--child-body"
                    | "--child-progress-date"
                    | "--child-due-date"
                    | "--clear-child-due"
                    | "--child-status"
            ) {
                return Err(invalid("Unsupported Todo field option"));
            }
        }
        cli_convenience::environment(&mut options, "todo.get", |n| std::env::var(n).ok())?;
        if options.body_file.is_some() {
            let body = options.read_body()?;
            options.body_file = None;
            options.body = Some(body);
        }
        validate_fields(&options)?;
        let prefix = stable_request_id(&options)?.to_owned();
        scoped(&options)?;
        if options.positionals.len() > 100 {
            return Err(invalid("At most 100 targets"));
        }
        if command == "create" {
            if options.base_revision.is_some()
                || options.filters.contains_key("status")
                || options.field("--clear-due").is_some()
            {
                return Err(invalid("Unsupported option for Todo creation"));
            }
            let texts = if options.positionals.is_empty() {
                vec![options.read_body()?]
            } else {
                if options.body.is_some() || options.body_file.is_some() {
                    return Err(invalid("Choose positional text or body"));
                }
                options.positionals.clone()
            };
            let children = new_children(&options)?;
            let tag_ids = tags(&options)?.unwrap_or_else(|| json!([]));
            let mut rows = Vec::new();
            for (i, text) in texts.iter().enumerate() {
                let rid = if texts.len() == 1 {
                    prefix.clone()
                } else {
                    format!("{prefix}:{}", i + 1)
                };
                if text.trim().is_empty() || text.chars().count() > 12000 {
                    return Err(invalid("Use nonempty Todo text up to 12000 characters"));
                }
                let mut p = todo_create_input(&options, Some(text), &rid)?;
                p["input"]["tagIds"] = tag_ids.clone();
                p["input"]["children"] = json!(children);
                rows.push(bounded_generated_params(p)?);
            }
            return Ok(rows);
        }
        if options.positionals.is_empty() {
            return Err(invalid("Todo update requires IDs"));
        }
        let ids = options
            .positionals
            .iter()
            .map(|s| positive(s))
            .collect::<AgentResult<Vec<_>>>()?;
        if ids.iter().collect::<std::collections::HashSet<_>>().len() != ids.len() {
            return Err(invalid("Duplicate Todo ID"));
        }
        if ids.len() > 1 && options.base_revision.is_some() {
            return Err(invalid("--base-revision requires one target"));
        }
        let editing_child = options.field("--edit-child").is_some();
        if (editing_child || options.field("--delete-child").is_some()) && ids.len() != 1 {
            return Err(invalid("Editing or deleting a child requires one parent"));
        }
        let shared = if editing_child {
            None
        } else {
            let values = changes(&options, &Value::Null)?;
            if !(1..=50).contains(&values.len()) {
                return Err(invalid("Supply 1–50 changes"));
            }
            Some(values)
        };
        let (workspace, connection) = required_connection(&options)?;
        let mut rows = vec![];
        for id in ids.iter() {
            let rid = if ids.len() == 1 {
                prefix.clone()
            } else {
                format!("{prefix}:todo:{id}")
            };
            let binding = bridge.binding(workspace, connection, &rid)?;
            let p = cli_convenience::get_params(&options, "todo.get", *id, &binding)?;
            let object = p["target"].clone();
            let current = if editing_child || options.base_revision.is_none() {
                let data = bridge.call(workspace, connection, "todo.get", p, &rid)?;
                if data["object"] != object {
                    return Err(invalid("Native Todo read returned different object"));
                }
                data
            } else {
                Value::Null
            };
            let revision = options
                .base_revision
                .or_else(|| current["revision"].as_u64())
                .filter(|r| *r > 0)
                .ok_or_else(|| invalid("Missing revision"))?;
            let specific;
            let changes = if let Some(values) = &shared {
                values
            } else {
                specific = changes(&options, &current)?;
                &specific
            };
            rows.push(json!({"requestId":rid,"input":{"target":object,"expectedRevision":revision,"changes":changes}}));
        }
        Ok(rows)
    })();
    match prepared {
        Ok(rows) => cli_batch::writes(
            &options,
            if command == "create" {
                "todo.create"
            } else {
                "todo.update"
            },
            rows,
            bridge,
            output,
        ),
        Err(e) => response(
            options.request_id.clone().unwrap_or_else(request_id),
            Err(e),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn child_edits_preserve_fields() {
        let mut o = Options::default();
        o.extra.insert("--edit-child".into(), vec!["7".into()]);
        o.extra.insert("--child-body".into(), vec!["new".into()]);
        let c=changes(&o,&json!({"snapshot":{"children":[{"id":7,"content":"old","progressDate":"2026-10-08","dueDate":"2026-10-09","status":"finished"}]}})).unwrap();
        assert_eq!(c[0]["content"], "new");
        assert_eq!(c[0]["dueDate"], "2026-10-09");
        assert_eq!(c[0]["status"], "finished");
    }
    #[test]
    fn rejects_conflicting_tags() {
        let mut o = Options::default();
        o.extra.insert("--tag-ids".into(), vec!["1,2".into()]);
        assert_eq!(tags(&o).unwrap(), Some(json!([1, 2])));
        o.extra.insert("--clear-tags".into(), vec![String::new()]);
        assert!(tags(&o).is_err());
    }
}
