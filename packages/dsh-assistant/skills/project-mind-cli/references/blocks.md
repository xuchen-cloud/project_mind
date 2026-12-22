# Native record block edits

Start with `mind record preview RECORD --line N --limit 3` for a bounded line window. Use `mind record blocks get RECORD [BLOCK_ID]` to inspect canonical block IDs. Then use `mind record patch RECORD --base-revision N` with an operation:

- `--replace-block BLOCK --body TEXT`
- `--delete-block BLOCK` (repeat this flag to delete several blocks atomically)
- `--insert-after BLOCK --body TEXT`
- `--append-block --body TEXT` (optional `--parent-block BLOCK`, `--position start|end`)
- `--append-inline BLOCK --body TEXT`

Use `--body-file PATH` or `--body-file -` for UTF-8 input. Block-producing operations accept `--block-type paragraph|heading|codeBlock|horizontalRule`; default is paragraph, heading is level 1. Horizontal rules accept no text. Text is literal native node content, not Markdown conversion. Use `--heading-level 1` through `6` with `--block-type heading`, or `--code-language LANGUAGE` with `--block-type codeBlock`.

For structured content, use `--markdown TEXT`, `--markdown-file PATH|-`, or `--copy-block RECORD_ID:BLOCK_ID` instead of body/type/attribute flags. Copied blocks retain their nested content and formatting while block identities are removed recursively. Markdown can produce several blocks for insertion or append; replacement requires exactly one block. Structured sources cannot be combined with one another or with literal body/type/attribute options.

`mind record markdown blocks --markdown-file PATH` checks conversion and returns a count. Add `--json` to inspect full nodes only when necessary. It requires `record.patch` and saves nothing. Each Markdown source is limited to 1 MiB. The final patch must fit 2 MiB. Copy uses the same scope and one bounded source block.

Always supply `--dry-run` to preview or `--request-id STABLE_ID` to commit. Preview does not reserve a revision or commit; inspect it, then repeat the same operation with the same base revision and a stable request ID. `--budget-chars` only controls preview output.

Replace, delete and inline edits fetch omitted hashes through a bounded `record.blocks.get` call pinned to the requested revision. The response must identify the exact record, revision, node and tree identity. A node exceeding the read budget fails rather than guessing a hash. `--block-hash HASH` skips the read for one replace, delete or inline operation; batch deletes fetch each hash separately. Concurrent edits fail the native revision/hash compare-and-swap checks.

Examples:

```sh
mind record patch 42 --base-revision 7 --append-block --body 'Next step' --dry-run
mind record patch 42 --base-revision 7 --append-block --body 'Next step' --request-id next-step-1
mind record patch 42 --base-revision 8 --delete-block BLOCK_A --delete-block BLOCK_B --dry-run
```

Separate different operations with `--then` to submit one atomic native patch:

```sh
mind record patch 42 --base-revision 8 --replace-block BLOCK_A --body 'Revised' --then --delete-block BLOCK_B --then --append-block --markdown '## Next step' --dry-run
```

Workspace, connection, project/scope, base revision, request ID, JSON output and preview options apply to the entire patch and may appear in any clause. Repeated common options must agree. Specify the record ID once before the first operation. All clauses use the same base revision; the complete operation list is submitted in one native patch, with no intermediate writes. Use each target, insertion anchor and append parent once, including the document root. To append multiple paragraphs, send one Markdown source. Parent and descendant targets cannot overlap. The limit is 100 operations. Standard input may supply at most one body or Markdown source. Preview first, then repeat with `--request-id STABLE_ID` in place of `--dry-run`.
