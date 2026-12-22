# Todo guide

## Short commands

```sh
mind todo create 'Review draft' 'Send notes' --due-date 2027-01-08 --request-id plan-1
mind todo list --status unfinished --parents-only --due-to 2027-01-08
mind todo done 12 13 --request-id close-1
mind todo get 12 13
```

Each quoted argument creates one parent (up to 100) with shared priority and deadline. Defaults match `--body-file`. One task uses the supplied request ID, multiple use `plan-1:1`, `plan-1:2` in order. Retain these exact IDs and contents. To recover a single uncertain item use its derived ID for that one task. Never renumber a partially completed batch. Use `--json` for full receipts. Use [native batches](batch.md) for different fields per task.

### Parent status shorthand

`mind todo done ID... --request-id PREFIX` completes parents; `mind todo reopen ID... --request-id PREFIX` reopens them. Supply the usual binding and exactly one scope (runtime defaults apply). Children retain their own status. At most 100 distinct positive IDs are accepted; all arguments are checked before connecting. Only binding, scope, request ID, JSON and help flags are accepted.

Each target is read and updated using its current native revision with CAS. A parent already in the desired status is reported without a write. One target uses the exact supplied request ID; multiple targets use `PREFIX:todo:ID`, independent of order. Choose a unique prefix per intended batch and retain it. Receipts are emitted in order (`--json` emits one JSON line with index, ID, skipped marker and native result). Processing stops at the first failure with a nonzero exit code and its index/ID; previous successes remain committed. This is not an atomic batch and there are no automatic retries.

After an uncertain result, inspect native state and the operation outcome before recovery. Rerunning this shorthand reads a fresh revision and may skip an already completed parent; it does not reconstruct the original update payload or receipt. For exact native replay retain the original request ID, expected revision and changes and use `todo update ID --base-revision N --status finished --request-id RID` for a completion. Never treat a skip as proof that this request performed the change. `mind todo done --help` and `mind todo reopen --help` work offline.

## Choose create or update

Apply the shared [binding/authorization check](binding.md#check-binding-and-authorization) and [write decision](writes.md#apply-the-requested-change) before creating or changing a Todo. Reuse relevant native evidence; if needed, list the intended scope with appropriate date/status filters and read plausible targets with `todo.get`.

- **Create:** the user means a distinct action or deliverable. Similar text alone does not justify merging; different dates, occurrences or delivery meaning can warrant separate Todos. A bounded list does not prove that no related Todo exists.
- **Update:** the user refers to the same action. Use its native ObjectRef and current revision; change only the requested content, status, priority, deadline or children, preserving other fields.
- **Append:** add a Subtask only for an action clearly subordinate to that parent Todo. Confirm the parent from native evidence; topical similarity or a progress note is insufficient. Save informational facts as a Record when that matches the user's intent.

## List the exact scope

See the [unified List guide](lists.md) for metadata/detail modes, ID batches, title/content matching, tag/tagIds filters and one-call counts. Subtasks inherit parent tags; use includeChildren:false when counting parent Todos.

For today/tomorrow, resolve the user's local calendar date, then pass that same explicit `YYYY-MM-DD` as both bounds. For undated work, use `undated:true` with no date bounds.

| Input | Meaning |
| --- | --- |
| `scope` | Required exact authorized Workspace or Project object scope. |
| `status` | Optional `unfinished` or `finished`; omission includes both. |
| `dueFrom`, `dueTo` | Optional inclusive due-date bounds. |
| `undated` | Optional boolean, default `false`; `true` is mutually exclusive with date bounds. |
| `includeChildren` | Optional boolean, default `true`. |
| `cursor` | Returned continuation cursor. |
| `limit`, `budgetChars` | Optional page bounds: 0–50 items (default 20; 0 counts only), 1–12000 serialized page characters (default 4000). |

```sh
mind todo list --status unfinished --due-from 2027-01-08 --due-to 2027-01-08
mind todo list --undated --parents-only --limit 0
mind todo get 12 --json
```

## Native field editing

```sh
mind todo update 12 13 --priority urgent_important --tag-ids 1,2 --request-id reprioritize-1
mind todo update 12 --body 'Revised task' --clear-due --clear-tags --base-revision 7 --request-id revise-1
mind todo create 'Release' --tag-ids 1,2 --add-child 'Verify' --add-child 'Publish' --child-progress-date 2027-01-08 --request-id release-1
mind todo update 12 --edit-child 8 --child-body 'Verified' --child-status finished --request-id child-1
mind todo update 12 --delete-child 8 --request-id remove-child-1
```

Update accepts shared body, priority, deadline, status and tags for up to 100 distinct IDs. Use `--due-date YYYY-MM-DD` or `--clear-due`, and `--tag-ids 1,2` or `--clear-tags`. `--body-file PATH|-` can replace `--body`. The CLI reads current revisions automatically. A known `--base-revision` skips the read for one target except when editing a child. Multiple updates derive `PREFIX:todo:ID`; a single update retains PREFIX.

Child adds require `--child-progress-date`; optional `--child-due-date` applies to every added child. Child editing accepts `--child-body`, `--child-progress-date`, `--child-due-date` or `--clear-child-due`, and `--child-status`. Unspecified child fields are preserved from the native snapshot. Add, edit and delete operations must be separate commands.

All native payloads are preflighted before sequential writes. CAS conflicts stop execution; earlier receipts remain valid. No automatic retries or atomic batch. After an uncertain failure retain the exact original payload, revision and request ID and inspect native outcomes before recovery.

## Values and date semantics

| Priority | Meaning |
| --- | --- |
| `urgent_important` | Urgent and important |
| `urgent_not_important` | Urgent, not important |
| `not_urgent_important` | Important, not urgent |
| `not_urgent_not_important` | Neither urgent nor important |

JSON `todo.create` requires an explicit `priority`, `dueDate`, `tagIds` and `children`; there is no JSON priority default. The `todo create --body-file` shorthand defaults to `not_urgent_not_important`, no due date, no tags and no children. Choose priority deliberately; use empty arrays when no tags/children are requested. Native new Todos and new Subtasks start `unfinished`; status values are exactly `unfinished` and `finished`.

Dates are valid calendar dates in exact `YYYY-MM-DD` form. `dueDate:null` means no deadline. Missing `dueDate` is invalid in create, each new child, `deadline`, `child_create` and `child_update`; it never means preserve. To leave a parent's deadline unchanged, omit the entire `deadline` change. To preserve a child's deadline, copy its current `dueDate`, including null, into `child_update`; this mutation also requires current content, `progressDate` and explicit status.

`progressDate` is the child's stored recording date, distinct from deadline, creation timestamp and completion timestamp. The UI parser supplies local today on add and preserves the existing value on edit; `@MMDD` / `@YYYYMMDD` sets **dueDate**, not progressDate. Native writes validate and store the supplied progressDate; the CLI does not infer it from content. Supply local today for a new child and preserve the read value on edit unless changing that date is intended. Native completion manages `completedAt` separately.
