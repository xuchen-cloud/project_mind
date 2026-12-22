//! Task-shaped schedule inputs; native bridge keeps Workspace authority.
use super::*;
pub(super) const USAGES: &str = "  mind schedule preview --start-date DATE --time HH:mm --repeat RULE [--interval N] [--weekdays 1,3] [--day-of-month N]\n  mind schedule receipt REQUEST_ID\n  mind schedule update ID... [--title TEXT] [--body TEXT | --body-file PATH|-] [--time HH:mm] [--start-date DATE] [--repeat RULE] [--interval N] [--weekdays 1,3] [--day-of-month N] [--enabled | --paused] --request-id RID\n  mind schedule pause|resume ID... --request-id RID\n  mind schedule run ID [ID...] --request-id RID\n  mind schedule delete ID [ID...] --request-id RID\n  mind schedule create TITLE --body PROMPT --request-id RID --start-date YYYY-MM-DD --time HH:mm --repeat weekdays|days|hours|weeks|monthly [--interval N] [--weekdays 1,3] [--day-of-month N] [--session-id ID] [--paused]\n";
fn field<'a>(o: &'a Options, key: &str) -> AgentResult<&'a str> {
    o.schedule_fields
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AgentError::new(
                ErrorCode::InvalidArgument,
                format!("Missing schedule field {key}"),
            )
        })
}
fn number(o: &Options, key: &str, max: u32) -> AgentResult<u32> {
    field(o, key)?
        .parse::<u32>()
        .ok()
        .filter(|n| *n > 0 && *n <= max)
        .ok_or_else(|| invalid("Invalid schedule number"))
}
fn create(o: &Options, rid: &str, session: Option<String>) -> AgentResult<Value> {
    if o.positionals.len() != 1 {
        return Err(invalid("Schedule create requires one TITLE"));
    }
    if o.body.is_some() && o.body_file.is_some() {
        return Err(invalid("Choose --body or --body-file"));
    }
    let title = &o.positionals[0];
    let prompt = o.read_body()?;
    if title.trim().is_empty()
        || prompt.trim().is_empty()
        || title.encode_utf16().count() > 200
        || prompt.encode_utf16().count() > 32000
    {
        return Err(invalid(
            "Supply a nonempty title (up to 200) and prompt (up to 32000)",
        ));
    }
    let rule = rule(o)?;
    let session = o
        .schedule_fields
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or(session)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| invalid("Provide --session-id or PROJECT_MIND_SESSION_ID"))?;
    Ok(
        json!({"requestId":rid,"input":{"title":title,"prompt":prompt,"sessionId":session,"enabled":!o.flags.contains("--paused"),"rule":rule}}),
    )
}
fn rule(o: &Options) -> AgentResult<Value> {
    let date = field(o, "startDate")?;
    let time = field(o, "time")?;
    if date.len() != 10
        || chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err()
        || time.len() != 5
        || chrono::NaiveTime::parse_from_str(time, "%H:%M").is_err()
    {
        return Err(invalid("Use a real YYYY-MM-DD date and HH:mm time"));
    }
    let kind = field(o, "repeat")?;
    let mut rule = json!({"kind":kind,"startDate":date,"time":time});
    if !matches!(kind, "weekdays" | "days" | "hours" | "weeks" | "monthly") {
        return Err(invalid("Unknown repeat rule"));
    }
    for (key, allowed) in [
        ("interval", matches!(kind, "hours" | "days" | "weeks")),
        ("weekdays", kind == "weeks"),
        ("dayOfMonth", kind == "monthly"),
    ] {
        if o.schedule_fields.contains_key(key) && !allowed {
            return Err(invalid(
                "Schedule field does not belong to this repeat rule",
            ));
        }
    }
    if matches!(kind, "hours" | "days" | "weeks") {
        rule["interval"] = json!(number(o, "interval", 10000)?);
    }
    if kind == "monthly" {
        rule["dayOfMonth"] = json!(number(o, "dayOfMonth", 31)?);
    }
    if kind == "weeks" {
        let days = field(o, "weekdays")?
            .split(',')
            .map(|s| {
                s.parse::<u8>()
                    .ok()
                    .filter(|n| (1..=7).contains(n))
                    .ok_or_else(|| invalid("Weekdays must be comma-separated 1–7"))
            })
            .collect::<AgentResult<Vec<_>>>()?;
        let unique = days.iter().collect::<std::collections::HashSet<_>>();
        if unique.len() != days.len() {
            return Err(invalid("Duplicate weekday"));
        }
        rule["weekdays"] = json!(days);
    }
    Ok(rule)
}

pub(super) fn read(command: &str, mut o: Options, bridge: &mut impl CliBridge) -> CliOutput {
    let rid = request_id();
    let result = (|| {
        let preview = command == "schedule.preview";
        for flag in &o.flags {
            if matches!(flag.as_str(), "--workspace" | "--connection" | "--json")
                || preview
                    && matches!(
                        flag.as_str(),
                        "--start-date"
                            | "--time"
                            | "--repeat"
                            | "--interval"
                            | "--weekdays"
                            | "--day-of-month"
                    )
            {
                continue;
            }
            return Err(AgentError::new(
                ErrorCode::InvalidArgument,
                format!("Unsupported {flag} for {command}"),
            ));
        }
        let params = if preview {
            if !o.positionals.is_empty() {
                return Err(invalid("Preview accepts only a schedule rule"));
            }
            json!({"rule":rule(&o)?})
        } else {
            match o.positionals.as_slice() {
                [id] if !id.trim().is_empty() && id.len() <= 128 => json!({"requestId":id}),
                _ => return Err(invalid("Specify one write request ID (1–128 bytes)")),
            }
        };
        cli_convenience::environment(&mut o, "schedule", |k| std::env::var(k).ok())?;
        let (workspace, connection) = required_connection(&o)?;
        registry::validate(command, &params)?;
        bridge.call(workspace, connection, command, params, &rid)
    })();
    response(rid, result)
}

fn update_rows(command: &str, o: &Options, bridge: &mut impl CliBridge) -> AgentResult<Vec<Value>> {
    let mut edit = o.clone();
    if let Some(enabled) = match command {
        "schedule.pause" => Some("--paused"),
        "schedule.resume" => Some("--enabled"),
        _ => None,
    } {
        edit.flags.insert(enabled.into());
    }
    if edit.flags.contains("--enabled") && edit.flags.contains("--paused") {
        return Err(invalid("Choose --enabled or --paused"));
    }
    if !edit.has_body()
        && edit.title.is_none()
        && edit.schedule_fields.is_empty()
        && !edit.flags.contains("--enabled")
        && !edit.flags.contains("--paused")
    {
        return Err(invalid("Specify a schedule field to update"));
    }
    if edit.body.is_some() && edit.body_file.is_some() {
        return Err(invalid("Choose --body or --body-file"));
    }
    let prompt = if edit.has_body() {
        Some(edit.read_body()?)
    } else {
        None
    };
    if prompt
        .as_ref()
        .is_some_and(|s| s.trim().is_empty() || s.encode_utf16().count() > 32000)
        || edit
            .title
            .as_ref()
            .is_some_and(|s| s.trim().is_empty() || s.encode_utf16().count() > 200)
    {
        return Err(invalid(
            "Supply a nonempty title (up to 200) or prompt (up to 32000)",
        ));
    }
    let (workspace, connection) = required_connection(o)?;
    let prefix = stable_request_id(o)?;
    let ids = identities(o, prefix)?;
    let list = bridge.call(workspace, connection, "schedule.list", json!({}), prefix)?;
    let tasks = list
        .as_array()
        .ok_or_else(|| AgentError::new(ErrorCode::RuntimeIncompatible, "Invalid schedule list"))?;
    let mut rows = ids;
    for row in &mut rows {
        let task = tasks
            .iter()
            .find(|t| t["id"] == row["input"]["id"])
            .ok_or_else(|| {
                AgentError::new(
                    ErrorCode::NotFound,
                    format!("No scheduled task {}", row["input"]["id"]),
                )
            })?;
        // Native updates replace the task. Only copy writable fields and retain
        // the saved session, even when this shell belongs to another one.
        let saved = &task["rule"];
        let mut fields = Options {
            schedule_fields: o.schedule_fields.clone(),
            ..Default::default()
        };
        for (key, source) in [
            ("startDate", "startDate"),
            ("time", "time"),
            ("repeat", "kind"),
        ] {
            fields
                .schedule_fields
                .entry(key)
                .or_insert_with(|| saved[source].clone());
        }
        if fields.schedule_fields["repeat"] == saved["kind"] {
            for key in ["interval", "dayOfMonth", "weekdays"] {
                if let Some(value) = saved.get(key) {
                    fields.schedule_fields.entry(key).or_insert_with(|| {
                        json!(match value.as_array() {
                            Some(a) => a.iter().map(Value::to_string).collect::<Vec<_>>().join(","),
                            None => value.to_string(),
                        })
                    });
                }
            }
        }
        let enabled = if edit.flags.contains("--paused") {
            json!(false)
        } else if edit.flags.contains("--enabled") {
            json!(true)
        } else {
            task["enabled"].clone()
        };
        let title = o
            .title
            .as_ref()
            .map_or_else(|| task["title"].clone(), |t| json!(t));
        let body = prompt
            .as_ref()
            .map_or_else(|| task["prompt"].clone(), |t| json!(t));
        row["input"]["task"] = json!({"title":title,"prompt":body,"enabled":enabled,"sessionId":task["sessionId"],"rule":rule(&fields)?});
    }
    Ok(rows)
}

fn identities(o: &Options, prefix: &str) -> AgentResult<Vec<Value>> {
    let mut rows = Vec::new();
    if o.positionals.is_empty() || o.positionals.len() > 100 {
        return Err(invalid("Provide 1–100 schedule IDs"));
    }
    let mut seen = std::collections::HashSet::new();
    for (i, id) in o.positionals.iter().enumerate() {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || !seen.insert(id)
        {
            return Err(invalid("Schedule IDs must be nonempty and distinct"));
        }
        let rid = if o.positionals.len() == 1 {
            prefix.to_owned()
        } else {
            format!("{prefix}:{}", i + 1)
        };
        if rid.len() > 128 {
            return Err(invalid("Derived schedule request ID exceeds 128 bytes"));
        }
        rows.push(json!({"requestId":rid,"input":{"id":id}}));
    }

    Ok(rows)
}

fn prepare(command: &str, o: &Options, session: Option<String>) -> AgentResult<Vec<Value>> {
    if command == "schedule.create" {
        let prefix = stable_request_id(o)?;
        Ok(vec![create(o, prefix, session)?])
    } else {
        identities(o, stable_request_id(o)?)
    }
}

pub(super) fn run(
    command: &str,
    mut options: Options,
    bridge: &mut impl CliBridge,
    output: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let rid = options.request_id.clone().unwrap_or_else(request_id);
    let prepared = (|| {
        let update = matches!(
            command,
            "schedule.update" | "schedule.pause" | "schedule.resume"
        );
        for flag in &options.flags {
            let allowed = matches!(
                flag.as_str(),
                "--workspace" | "--connection" | "--request-id" | "--json"
            ) || (matches!(command, "schedule.create" | "schedule.update")
                && matches!(
                    flag.as_str(),
                    "--body"
                        | "--body-file"
                        | "--start-date"
                        | "--time"
                        | "--repeat"
                        | "--interval"
                        | "--weekdays"
                        | "--day-of-month"
                        | "--paused"
                ))
                || (command == "schedule.create" && flag == "--session-id")
                || (command == "schedule.update"
                    && matches!(flag.as_str(), "--title" | "--enabled"));
            if !allowed {
                return Err(AgentError::new(
                    ErrorCode::InvalidArgument,
                    format!("{command} does not accept {flag}"),
                ));
            }
        }
        cli_convenience::environment(&mut options, "schedule", |n| std::env::var(n).ok())?;
        required_connection(&options)?;
        if update {
            update_rows(command, &options, bridge)
        } else {
            prepare(
                command,
                &options,
                std::env::var("PROJECT_MIND_SESSION_ID").ok(),
            )
        }
    })();
    let rows = match prepared {
        Ok(rows) => rows,
        Err(e) => return response(rid, Err(e)),
    };
    let method = if matches!(command, "schedule.pause" | "schedule.resume") {
        "schedule.update"
    } else {
        command
    };
    cli_batch::writes(&options, method, rows, bridge, output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identities_are_preflighted_and_stable() {
        let o = Options {
            request_id: Some("run".into()),
            positionals: vec!["a".into(), "b".into()],
            ..Options::default()
        };
        let rows = prepare("schedule.run", &o, None).unwrap();
        assert_eq!(rows[1]["requestId"], "run:2");
        assert_eq!(rows[1]["input"]["id"], "b");
        let mut duplicate = o;
        duplicate.positionals.push("a".into());
        assert!(prepare("schedule.delete", &duplicate, None).is_err());
    }
    #[test]
    fn create_never_guesses_missing_rule_fields() {
        let mut o = Options {
            positionals: vec!["Review".into()],
            body: Some("Summarize".into()),
            ..Options::default()
        };
        for (k, v) in [
            ("repeat", "weeks"),
            ("startDate", "2026-12-22"),
            ("time", "09:00"),
            ("weekdays", "1,3"),
        ] {
            o.schedule_fields.insert(k.into(), json!(v));
        }
        assert!(create(&o, "rid", Some("session".into())).is_err());
        o.schedule_fields.insert("interval".into(), json!("2"));
        let p = create(&o, "rid", Some("session".into())).unwrap();
        assert_eq!(p["input"]["rule"]["weekdays"], json!([1, 3]));
        o.schedule_fields
            .insert("startDate".into(), json!("2026-02-30"));
        assert!(create(&o, "rid", Some("session".into())).is_err());
    }
}
