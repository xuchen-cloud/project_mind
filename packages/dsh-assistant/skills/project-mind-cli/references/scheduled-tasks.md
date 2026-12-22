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
mind schedule run TASK_ID --request-id run-once
mind schedule delete TASK_ID OTHER_TASK_ID --request-id remove-tasks
```

Workspace and connection use the usual explicit flags or environment defaults.
Session defaults to `PROJECT_MIND_SESSION_ID`; explicit `--session-id` wins.
Task creation requires one title, a nonempty prompt (`--body` or `--body-file`),
a real start date, a 24-hour time, a repeat rule and a session ID. It creates an
enabled task. No date, time, session or interval is guessed.

For hours, days and weeks include `--interval N`. Weeks also require `--weekdays 1,3`. For monthly use `--day-of-month N`. Update and pause use the full DTO below.

Run and delete take 1–100 distinct IDs. A single ID uses the supplied request ID. Multiple IDs use `RID:1`, `RID:2`, etc. Preserve the same order on replay. Output is JSONL. The first failure stops later calls and leaves earlier commits in place.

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

Example JSON for weekdays at 09:00 (replace the date, request ID and Session with actual values):

```json
{
  "requestId": "weekly-summary-unique-request",
  "input": {
    "title": "项目日报",
    "prompt": "查看本工作区各项目的最新记录与待办，汇总今天需要关注的事项。",
    "sessionId": "ACTUAL_PROJECT_MIND_SESSION_ID",
    "enabled": true,
    "rule": { "kind": "weekdays", "startDate": "2026-10-26", "time": "09:00" }
  }
}
```

Send this DTO using [Shell input](shell-input.md): Bash can use `--input-file -` on stdin; PowerShell should use the UTF-8 temporary-file recipe. Reuse runtime binding defaults (or the external binding flags) and omit shorthand `--workspace-scope`/`--project` when using JSON input. Retain the same requestId and exact payload if an outcome is uncertain: replay is idempotent, and reusing the ID for a different payload is rejected.

## Manage and verify

Use `schedule.list` to obtain actual task IDs and current fields. Update takes `{ "requestId": "...", "input": { "id": "...", "task": { ...complete task input... } } }`. Preserve the original `sessionId`. Set `enabled:false` to pause and `enabled:true` to resume; do not delete/recreate for an edit.

Manual execution takes `{ "requestId": "...", "input": { "id": "..." } }` through `mind schedule run` with the [Shell input](shell-input.md) transport and the current binding. It sends the saved instructions to the original Session once, even when paused, and preserves the rule, enabled state and next scheduled occurrence. This starts real work: run only when the user requests a run or an immediate validation. Retain the requestId for uncertain retries; a deliberate second run needs a new requestId. Success confirms durable message delivery, not AI completion. In task management, **立即执行** opens the original conversation after delivery so the user can inspect the result.

Delete takes `{ "requestId": "...", "input": { "id": "..." } }` and stops future triggers while retaining existing conversation messages. `mind schema schedule.update --json` and `mind schema schedule.delete --json` expose the precise DTOs.

Verify success by reading `schedule.list` and report the saved title, local time zone and next occurrence. Scheduled Tasks have persistent request replay rather than a native Record/Todo Operation Receipt. Never claim creation from an unsaved draft or tool intent.

The application must be running with that Workspace open. On recovery only the latest missed occurrence is caught up. The feature does not run in the cloud or while the computer is off. Errors appear in task management; receipt of a scheduled message does not prove AI completed the work.
