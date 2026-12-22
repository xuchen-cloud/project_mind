# Run multiple commands

Use one command for the same operation on many IDs. For different operations, pass ordinary arguments to `mind batch --` in the bound shell. Separate commands with a standalone `::`. Quote arguments as usual. Use `--body=::` for that literal text.

```sh
mind batch -- record query '发布' :: file query '交付' :: todo list --status unfinished
mind batch -- todo update 12 --due-date 2027-01-08 --request-id plan-a :: todo done 13 --request-id plan-b
```

- Up to 100 commands and 8 MiB total stdout. Each command keeps its own output format. Use `--json` on each command for machine-readable responses. Ordinary calls share one binding. Binary uploads handle their own transport.
- Use the runtime Workspace and connection. Set `--project ID` or `--workspace-scope` on individual scoped commands if needed. No nested batches or shell syntax inside the batch.
- Use distinct request IDs, including derived IDs. Empty commands and duplicate explicit IDs fail up front. Each command validates its own inputs when reached. A nonzero exit stops later commands and reports the failing index. Earlier writes persist. Inspect receipts before retrying.

## Native request batches

`mind batch --input-file requests.jsonl --json` runs 1–100 native DTO requests in order with the current Workspace and connection (or explicit `--workspace PATH --connection ID`). Omit the file or use `-` to read stdin. UTF-8 and a leading UTF-8 BOM are accepted; the input limit is 2 MiB.

```jsonl
{"method":"contact.search","params":{"query":"Ada"}}
{"method":"contact.create","params":{"requestId":"import-ada-001","fields":{"name":"Ada Lovelace"}}}
{"method":"contact.search","params":{"query":"Ada Lovelace"}}
```

Each line uses the native method name, not a CLI shortcut like `todo.done` or `file.get`. Every row is unconditional. Only run the example if creation was requested and the intended contact is distinct. For a lookup that determines whether to write, inspect the lookup first. To group two independent reads in Bash:

```bash
mind batch <<'JSONL'
{"method":"project.list","params":{}}
{"method":"contact.search","params":{"query":"Ada"}}
JSONL
```

For [PowerShell](shell-input.md#powershell), use a UTF-8 JSONL file. Use `mind schema METHOD` to obtain each native DTO. Supply native scope fields in every scoped request. Batch does not inherit a project scope or expand shell commands. Only registered native methods are accepted. Every mutation needs a stable, distinct `requestId`.

Before connecting, the CLI checks the JSONL syntax, method names, DTO shapes, read bounds and mutation IDs for all rows. Business rules, target versions and permissions can still fail during execution. Each row still undergoes native grant and ownership checks. Results stream as compact JSONL envelopes with a physical input `row`, `requestId`, `ok`, and `data` or `error`. Output is limited to 8 MiB.

Execution stops on the first failed call or output failure. Stderr identifies the row and prior successes. Earlier writes remain committed. There is no transaction rollback or automatic retry. If delivery fails after a mutation, inspect its receipt and reuse the original request ID and DTO when resolving the uncertain outcome. `mind batch --help` is offline.
