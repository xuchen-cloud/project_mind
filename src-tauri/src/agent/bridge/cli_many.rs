//! Reuse single-object reads and their native paging, binding and error semantics.
use super::*;

fn targets(options: &mut Options) -> AgentResult<Vec<String>> {
    if options.object_id.is_some()
        || options.input_file.is_some()
        || options.cursor.is_some()
        || options.revision.is_some()
        || options.request_id.is_some()
    {
        return Err(invalid("Multi-get takes positional IDs or -; use --id, --input-file, --cursor, --revision or --request-id only for a single get"));
    }
    let mut ids = std::mem::take(&mut options.positionals);
    if ids == ["-"] {
        ids = read_text_file("-", "ID input")?
            .split_whitespace()
            .take(101)
            .map(String::from)
            .collect();
    }
    if ids.len() > 100 {
        return Err(invalid(
            "At most 100 IDs per get; narrow the list or split it into groups",
        ));
    }
    for id in &ids {
        cli_convenience::object_id(options, Some(id))?;
    }
    Ok(ids)
}

pub(super) fn get(
    mut options: Options,
    mut sink: Option<&mut dyn FnMut(&str) -> AgentResult<()>>,
    mut read: impl FnMut(Options, &mut dyn FnMut(&str) -> AgentResult<()>) -> CliOutput,
) -> CliOutput {
    let ids = match targets(&mut options) {
        Ok(ids) => ids,
        Err(error) => return response(request_id(), Err(error)),
    };
    let mut out = CliOutput {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 0,
    };
    let mut remaining = 8 * 1024 * 1024;
    let mut write = |s: &str| -> AgentResult<()> {
        if s.len() > remaining {
            return Err(AgentError::new(
                ErrorCode::BudgetExceeded,
                "Combined get output exceeds 8 MiB; request fewer IDs or a smaller window",
            ));
        }
        remaining -= s.len();
        if let Some(output) = sink.as_deref_mut() {
            output(s)
        } else {
            out.stdout.push_str(s);
            Ok(())
        }
    };
    for (index, id) in ids.iter().enumerate() {
        options.positionals = vec![id.clone()];
        let result = read(options.clone(), &mut write);
        if !result.stderr.is_empty() {
            out.stderr.push_str(&format!("ID {id}: {}", result.stderr));
        }
        if !result.stdout.is_empty() {
            if let Err(error) = write(&result.stdout) {
                out.stderr
                    .push_str(&format!("ID {id}: {}\n", error.message));
                out.exit_code = exit_code(&error);
                break;
            }
        }
        if result.exit_code != 0 {
            out.stderr.push_str(&format!(
                "Stopped at ID {id} ({} of {}); output may be partial.\n",
                index + 1,
                ids.len()
            ));
            out.exit_code = result.exit_code;
            break;
        }
    }
    out
}
