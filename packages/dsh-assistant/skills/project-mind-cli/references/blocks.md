# Native record block edits

Use `mind record blocks get RECORD --base-revision N` to inspect canonical block IDs. Then use `mind record patch RECORD --base-revision N` with exactly one operation:

- `--replace-block BLOCK --body TEXT`
- `--delete-block BLOCK` (repeat this flag to delete several blocks atomically)
- `--insert-after BLOCK --body TEXT`
- `--append-block --body TEXT` (optional `--parent-block BLOCK`, `--position start|end`)
- `--append-inline BLOCK --body TEXT`

Use `--body-file PATH` or `--body-file -` for UTF-8 input. Block-producing operations accept `--block-type paragraph|heading|codeBlock|horizontalRule`; default is paragraph, heading is level 1. Horizontal rules accept no text. Text is literal native node content, not Markdown conversion. Complex structured nodes remain available through the existing JSON patch interface.

Always supply `--dry-run` to preview or `--request-id STABLE_ID` to commit. Preview does not reserve a revision or commit; inspect it, then repeat the same operation with the same base revision and a stable request ID. `--budget-chars` only controls preview output.

Replace, delete and inline edits fetch omitted hashes through a bounded `record.blocks.get` call pinned to the requested revision. The response must identify the exact record, revision, node and tree identity. A node exceeding the read budget fails rather than guessing a hash. `--block-hash HASH` skips the read for one replace, delete or inline operation; batch deletes fetch each hash separately. Concurrent edits fail the native revision/hash compare-and-swap checks.

Examples:

```sh
mind record patch 42 --base-revision 7 --append-block --body 'Next step' --dry-run
mind record patch 42 --base-revision 7 --append-block --body 'Next step' --request-id next-step-1
mind record patch 42 --base-revision 8 --delete-block BLOCK_A --delete-block BLOCK_B --dry-run
```
