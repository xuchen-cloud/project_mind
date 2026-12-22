//! Task-shaped schedule inputs; native bridge keeps Workspace authority.
use super::*;
pub(super) const USAGES: &str = "  mind schedule run ID [ID...] --request-id RID\n  mind schedule delete ID [ID...] --request-id RID\n  mind schedule create TITLE --body PROMPT --request-id RID --start-date YYYY-MM-DD --time HH:mm --repeat weekdays|days|hours|weeks|monthly [--interval N] [--weekdays 1,3] [--day-of-month N] [--session-id ID]\n";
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
    if title.trim().is_empty() || prompt.trim().is_empty() {
        return Err(invalid("Schedule title and prompt must not be empty"));
    }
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
        rule["interval"] = json!(number(o, "interval", u32::MAX)?);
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
    let session = o
        .schedule_fields
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or(session)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| invalid("Provide --session-id or PROJECT_MIND_SESSION_ID"))?;
    Ok(
        json!({"requestId":rid,"input":{"title":title,"prompt":prompt,"sessionId":session,"enabled":true,"rule":rule}}),
    )
}
fn prepare(command: &str, o: &Options, session: Option<String>) -> AgentResult<Vec<Value>> {
    if o.flags.iter().any(|f| {
        !matches!(
            f.as_str(),
            "--workspace" | "--connection" | "--request-id" | "--json" | "--format"
        ) && !(command == "schedule.create"
            && matches!(
                f.as_str(),
                "--body"
                    | "--body-file"
                    | "--start-date"
                    | "--time"
                    | "--repeat"
                    | "--interval"
                    | "--weekdays"
                    | "--day-of-month"
                    | "--session-id"
            ))
    }) || o.format.as_deref().is_some_and(|f| f != "json")
    {
        return Err(invalid("Unsupported schedule shorthand flag"));
    }
    let prefix = stable_request_id(o)?;
    let mut rows = Vec::new();
    if command == "schedule.create" {
        rows.push(create(o, prefix, session)?);
    } else {
        if !matches!(command, "schedule.run" | "schedule.delete")
            || o.positionals.is_empty()
            || o.positionals.len() > 100
        {
            return Err(invalid("Provide 1–100 schedule IDs"));
        }
        let mut seen = std::collections::HashSet::new();
        for (i, id) in o.positionals.iter().enumerate() {
            if id.trim().is_empty() || !seen.insert(id) {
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
    }
    Ok(rows)
}
pub(super) fn run(
    command: &str,
    mut options: Options,
    bridge: &mut impl CliBridge,
    output: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
) -> CliOutput {
    let rid = options.request_id.clone().unwrap_or_else(request_id);
    let prepared = (|| {
        let rows = prepare(
            command,
            &options,
            std::env::var("PROJECT_MIND_SESSION_ID").ok(),
        )?;
        cli_convenience::environment(&mut options, "schedule", |n| std::env::var(n).ok())?;
        required_connection(&options)?;
        Ok(rows)
    })();
    let rows = match prepared {
        Ok(rows) => rows,
        Err(e) => return response(rid, Err(e)),
    };
    cli_batch::writes(&options, command, rows, bridge, output)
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
