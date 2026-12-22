# Scheduled Tasks

A Scheduled Task sends instructions into its original Workspace conversation at its scheduled time, and AI executes them with the Workspace model and permissions. It differs from a Todo: a Todo tracks an action; a Scheduled Task automatically starts work.

## Use the current Workspace Session

Use the supplied native Workspace/connection binding. `PROJECT_MIND_SESSION_ID` is supplied by the native shell adapter for the actual conversation; use it as `sessionId`, without guessing or selecting a similarly titled conversation. Creation from a Project conversation is denied: ask the user to use a Workspace conversation. Standalone CLI callers may select an existing Workspace Session from `mind session list --workspace-scope`; do not use Project Session IDs.

Require `schedule.read` for listing and `schedule.manage` for mutations. Read-only execution cannot create, edit, pause, delete or manually run tasks. External connections must explicitly grant task management for the whole Workspace; ordinary content write access is insufficient.

The commands below use **Bash** binding syntax; PowerShell callers should first read [Shell input](shell-input.md#powershell).

```bash
mind schedule --help
mind schema schedule.create --json
mind schedule list --json
```

When the user asks in natural language to schedule work, resolve the name, instruction, local first date/time and repetition, then create it through the CLI. Ask only for information that materially affects the requested schedule. Do not just promise to remember or create a Todo. The Host supplies the system's local IANA time zone; do not invent a `timeZone` field.

Before creating, use the user's known target, scope, data source, access requirements, deduplication rule and failure handling. Clarify missing details only when they affect the outcome. Put the instructions needed at execution time in the saved prompt. For example, a daily weather log needs the city and destination, a reachable weather source and instructions for existing dates or unavailable data.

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

Verify success by reading `schedule.list` and report the saved title, local time zone and next occurrence. Scheduled Tasks have persistent request replay rather than a native Record/Todo Operation Receipt. Never claim creation from an unsaved draft or tool intent.

The application must be running with that Workspace open. On recovery only the latest missed occurrence is caught up. The feature does not run in the cloud or while the computer is off. Errors appear in task management; receipt of a scheduled message does not prove AI completed the work.
