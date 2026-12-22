# Native request batches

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
