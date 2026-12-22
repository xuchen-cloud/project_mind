# Writes, recovery and verification

Use the current authorized binding. Consult [Binding and authorization](binding.md) for missing scope or permission failures. Command examples use **Bash**; PowerShell must use [Shell input](shell-input.md#powershell).

For address-book changes use [Contacts](contacts.md) instead: contact permissions and receipts are separate, and the recovery/undo APIs below do not cover contacts.

## Apply the requested change

Before creating, modifying or appending to a Todo, Record or File:

1. Establish the authorized scope and the object or independent outcome the user means. Reuse native evidence already read for this task.
2. If evidence is insufficient, use bounded relevant native lists/source queries and necessary pagination within that authorization. Stop once the target/creation decision is supported. A finite query or unread page cannot prove no matching object exists; if ambiguity affects identity or could overwrite the wrong content, ask the user before writing.
3. Choose create, modify or append using the [Todo rules](todo.md#choose-create-or-update) or [Record/File rules](record-file.md#choose-create-or-continue). A similar title/text alone does not settle identity.

For an existing target, read the content needed for the edit and keep its current CAS baseline: Todo `expectedRevision`, Record `baseRevision`, File `expectedVersionNumber` and `expectedContentHash`. Reuse a sufficient current native read; reread after intervening changes or a conflict. Use the field commands in the relevant branch guide.

Allocate one stable request ID per intended mutation (1–128 UTF-8 bytes) and retain it with the exact payload, excluding credentials. Record `replace|append|edit` shortcuts take literal text or text files, `--base-revision` and `--request-id` as described in [Record edits](record-file.md#record-text-edits). Advanced DTO writes usually use `{"requestId":"…","input":{…}}`; `record.patch` takes native RecordPatch JSON. If also supplied as `--request-id`, the ID must match the payload. Preview/staging is not a save.

Each object's mutation settles independently, with recovery/undo tied to its native receipt/version. Keep a separate stable identity and readback for each intended mutation.

### Recover from the actual outcome

Use `--json` for full native receipts. Positional Todo commands default to short text. Multi-item commands emit one line per attempted item after preflight. Read stdout and stderr even on failure. JSON responses contain `ok` and either `data` or `error`. Inspect `error.code`, `message`, `retryable` and `details`.

- **Transport failure:** connection refusal, processing timeout and malformed protocol are distinct. Processing has a bounded default deadline that covers extraction queueing/processing. Errors expose safe `requestId`/`method`; `writeStateUnknown:true` means the server may have committed despite losing the response. The client does not retry mutations automatically.
- **Uncertain write:** inspect receipts through the same connection's `operation.list` / `operation.get`, and replay only the original request ID with its exact payload to resolve the outcome. Never blindly allocate new IDs and repeat a possibly successful write.
- **Revision conflict:** reread the target, reconcile the requested change with current content, then build a new mutation with the current baseline and a new stable ID. Preserve unrelated fields; never guess or increment a revision.
- **Input failure:** correct the DTO against the schema after establishing the failed attempt did not commit; a changed payload is a new mutation.
- **Permission/binding failure:** stop for the required user/runtime action; grants and read-only mode still apply.
- **Requested undo/restoration:** discover `operation.undo` or `operation.restore_created` (CLI `operation restore-created`), use its current revision guard and a new stable ID. Creation withdrawal preserves identity; restoration is not another create.

```sh
mind operation get OPERATION_ID
mind operation undo OPERATION_ID --base-revision 7 --request-id undo-1
mind operation restore-created CREATION_ID --base-revision 8 --request-id restore-1
mind operation undo FIRST_ID@7 SECOND_ID@12 --request-id undo-group
mind record restore 44 VERSION_ID --base-revision 7 --request-id revert-1
```

Undo checks the current head. Restore-created needs the original creation operation ID and the withdrawal revision. Multiple operations use `RID:1`, `RID:2` in order. Check the object, scope and revision for each operation first.

## Verify and report

A write is complete when the native success result and **Operation Receipt** identify the actual object/version, and a fresh authorized read confirms the requested fields or content. For several requested writes, use the current per-object methods with a request ID, exact payload, receipt/replay and readback for each mutation. Report saved objects/versions and any failed, uncertain or unattempted items separately; partial success is not an atomic batch. Retain operation IDs and before/after revisions. A preview, upload stage, local file or model statement is not persistence evidence.

For binary Files, verify both the exact bytes (fixed version/hash/length) and the requested document meaning through Office inspect. A matching hash alone does not prove the requested content. A subsequent v2 edit must use the newly returned version/hash as its baseline; do not carry forward v1 CAS values.

Frontend automatic refresh is a separate product acceptance check. If UI acceptance is requested, verify that the already-open view updates without manual refresh. Receipt plus readback proves persistence; claim automatic refresh only when observed. Report any unverified UI behavior separately from the saved result.

For Word/Excel/PowerPoint generation or layout/structure editing, use the bundled [GenOffice authoring Skill](../../genoffice-authoring/SKILL.md) and the actual native Office tools.
