# Scheduled Tasks

A Scheduled Task sends instructions into its original Workspace conversation at its scheduled time, and AI executes them with the Workspace model and permissions. It differs from a Todo: a Todo tracks an action; a Scheduled Task automatically starts work.

## Use the current Workspace Session

Use the [runtime binding](binding.md#runtime-defaults). In the embedded shell run the examples directly. If explicit flags are needed, copy the actual `--workspace` and `--connection` flags from the supplied invocation. When scope is unclear, `mind doctor --json` reports the verified `currentSession.scope` and `currentSession.sessionId`. External callers get `null`. Never infer the active Session from `authorization.workspaceContent`. `PROJECT_MIND_SESSION_ID` is supplied by the native shell adapter for the actual conversation; use it as `sessionId`, without guessing or selecting a similarly titled conversation. Creation from a Project conversation is denied: ask the user to use a Workspace conversation. Standalone CLI callers may select an existing Workspace Session from `mind session list --workspace-scope`; do not use Project Session IDs.

Require `schedule.read` for list, preview and receipt and `schedule.manage` for mutations. Read-only execution cannot create, edit, pause, delete or manually run tasks. External connections must explicitly grant task management for the whole Workspace; ordinary content write access is insufficient.

The commands below use **Bash** binding syntax; PowerShell callers should first read [Shell input](shell-input.md#powershell).

```bash
mind schedule --help
mind schema schedule.create --json
mind schedule list
mind schedule preview --start-date 2027-01-01 --time 09:00 --repeat weekdays
mind schedule receipt morning-create
```

When the user asks in natural language to schedule work, resolve the name, instruction, local first date/time and repetition, then create it through the CLI. Ask only for information that materially affects the requested schedule. Do not just promise to remember or create a Todo. The Host supplies the system's local IANA time zone; do not invent a `timeZone` field.

Before creating, use the user's known target, scope, data source, access requirements, deduplication rule and failure handling. Clarify missing details only when they affect the outcome. Put the instructions needed at execution time in the saved prompt. For example, a daily weather log needs the city and destination, a reachable weather source and instructions for existing dates or unavailable data.

## Preview and verify

`schedule preview` takes the same rule flags as create. It returns five future `occurrences` with UTC `at`, offset-bearing `local` and the host IANA `timeZone`. It saves nothing and sends no message. Preview does not validate Session binding, model or external access.

The list, create and run shortcuts omit prompts. Add `--json` when the saved instructions are needed. Verify `id`, `sessionId`, `createdAt`, `nextRunAt` (UTC) and `nextRunAtLocal`. Paused tasks have no next run. `creationRequestId` identifies creation and `lastMutationRequestId` the latest explicit mutation. Legacy or untracked fields may be null.

After an uncertain write, use `schedule receipt RID` for a compact `taskId`, `operation` and `status`. A persisted configuration, a delivered manual message and completed AI work are three distinct outcomes. Inspect the original conversation for completion. The task ID stays with the task. A request ID identifies a single write. Identical payloads replay across CLI processes and scheduler restarts. Changed payloads require fresh IDs. For a retryable transport error check the receipt before repeating the exact write. Fix binding, model, permission or rule errors first.

## Short commands

```sh
mind schedule create 'Morning summary' --body 'Summarize today’s work' --request-id morning-create --start-date 2026-12-22 --time 09:00 --repeat weekdays
mind schedule create 'Weekly review' --body 'Review open work' --request-id weekly-create --start-date 2026-12-22 --time 17:00 --repeat weeks --interval 2 --weekdays 1,3
mind schedule update TASK_ID --time 10:30 --title 'Review' --request-id shift-1
mind schedule pause TASK_ID OTHER_TASK_ID --request-id pause-1
mind schedule resume TASK_ID --request-id resume-1
mind schedule run TASK_ID --request-id run-once
mind schedule delete TASK_ID OTHER_TASK_ID --request-id remove-tasks
```

Workspace and connection use the usual explicit flags or environment defaults.
Session defaults to `PROJECT_MIND_SESSION_ID`; explicit `--session-id` wins.
Task creation requires one title, a nonempty prompt (`--body` or `--body-file`),
a real start date, a 24-hour time, a repeat rule and a session ID. It creates an
enabled task unless you add `--paused`. No date, time, session or interval is guessed.

For hours, days and weeks include `--interval N`. Weeks also require `--weekdays 1,3`. For monthly use `--day-of-month N`. When changing the repeat kind, pass every required qualifier for the new kind.

Update, pause, resume, run and delete take 1–100 distinct IDs. A single ID uses the supplied request ID. Multiple IDs use `RID:1`, `RID:2`, etc. Preserve the same order on replay. Update, pause and resume print short receipts. Add `--json` for full task data. The first failure stops later calls and leaves earlier commits in place.

## Example saved prompt for a daily weather record

Use the scheduled message’s `scheduledAt` (UTC), `executedAt` (actual dispatch time), `timeZone` and `businessDate` (local date of the planned occurrence). A late catch-up keeps the original business date. Manual runs use `scheduledAt: null` and the execution date in the task zone. Prompt text is literal. There are no template variables or code substitutions.

Example for an agreed Shanghai destination, source and network access in a Workspace Session. Confirm only missing material details. The example uses a public endpoint without a key. If using a credentialed provider, confirm access without storing secrets in the prompt.

```sh
mind schedule create 'Shanghai daily weather' --start-date 2027-01-01 --time 14:00 --repeat days --interval 1 --request-id shanghai-weather-setup-1 --body-file - <<'PROMPT'
Use businessDate from the execution context, including for late delivery. Write a Workspace-owned Record titled "Shanghai weather YYYY-MM-DD" with the actual business date. Put the searchable key weather-shanghai-YYYY-MM-DD on the first line.
Read the Open-Meteo daily forecast for Shanghai (31.23,121.47) over HTTPS in Asia/Shanghai. Verify the returned date, units, high and low. If that date is unavailable, the network fails or access is denied, report the failure in this conversation and stop. Never invent values.
Search Workspace Records for the exact key. Check all matching pages and read candidates to confirm scope and key. If the search is incomplete or multiple records match, report the ambiguity and stop. For one match, update only the weather block using its head revision and a fresh request ID for changed data. Keep unrelated notes. Skip identical data. Only when no match exists, create the record with a stable request ID derived from the key. On an uncertain result, check for the record and retry only the identical request with that ID. Report the saved Record ID or failure here.
PROMPT
```

## Inputs and recurrence

Create takes `{ "requestId": "stable-id", "input": { "title": "...", "prompt": "...", "sessionId": "...", "enabled": true, "rule": { ... } } }`.

All rules require `startDate` (`YYYY-MM-DD`) and `time` (`HH:mm`). Choose exactly the fields for the selected rule:

| kind | Additional fields | Meaning |
| --- | --- | --- |
| `hours` | `interval`: positive integer | Every N hours from the first date/time, using fixed elapsed time. |
| `days` | `interval`: positive integer | Every N local calendar days at the chosen time. |
| `weekdays` | none | Monday through Friday at the chosen time; public holidays are included. |
| `weeks` | `interval`: positive integer; `weekdays`: ISO weekday array (Monday=1, Sunday=7) | Selected weekdays every N weeks, anchored to the week containing startDate. |
| `monthly` | `dayOfMonth`: 1–31 | That date each month; months without the date are skipped. |

Calendar rules skip missing daylight-saving times and use only the earlier instant for repeated times. An hourly rule preserves its fixed duration across daylight-saving changes.

## Manage and verify

`schedule update ID...` reads the list once, keeps each original Session and omitted fields, and sends complete tasks to the native scheduler. Set a new prompt with `--body TEXT` or `--body-file PATH|-`. Use `--paused` or `--enabled` to combine a state change with an edit. This API has no revision check. Avoid concurrent edits to the same task. After an uncertain outcome, inspect the saved task before resubmitting.

`mind schedule run TASK_ID --request-id RID` sends the saved instructions to the original Session once, even when paused, and preserves the next occurrence. Use it only for requested runs. Delivery confirms that the message arrived. Check the conversation for completion. Use a new request ID for a deliberate second run.

`mind schedule delete TASK_ID --request-id RID` stops future triggers and retains existing conversation messages.

Report the verified title, local time zone and next occurrence. Never run a real task to test setup. A manual run can trigger real writes.

The application must be running with that Workspace open. On recovery only the latest missed occurrence is caught up. The feature does not run in the cloud or while the computer is off. Errors appear in task management; receipt of a scheduled message does not prove AI completed the work.
