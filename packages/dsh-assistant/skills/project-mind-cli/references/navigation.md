# Read-only navigation

Use the workspace and connection flags or `PROJECT_MIND_WORKSPACE` and
`PROJECT_MIND_CONNECTION`. Scoped reads accept `--project ID` or
`--workspace-scope`; their environment defaults match `context get`.
Operation list shows this connection’s committed receipts in the selected scope. Operation get accepts just an operation ID.

```sh
mind record versions list 42 --project 7 --limit 10
mind record versions get 42 VERSION_ID --project 7 --budget-chars 4000
mind record versions compare 42 BEFORE_VERSION_ID AFTER_VERSION_ID --project 7
mind operation get OPERATION_ID
mind operation list --project 7 --limit 10
mind knowledge search 'release decisions' --project 7 --limit 8
mind knowledge search 'release' --kind topic,decision
mind knowledge get node:topic --project 7 --view outline --budget-chars 2000
mind knowledge get NODE_ID --sections SECTION_A,SECTION_B --version 4
mind context overview get --sections profile,actions --item-ids ITEM_A,ITEM_B --version 5
mind context overview get --project 7 --budget-chars 4000
```

Use native 32-character Record version IDs for get and compare. Version list
`--cursor` is the numeric `nextBefore` value; compare, knowledge, overview and
operation list cursors are opaque native continuations. Only list/search
commands accept `--limit`. Version get and operation get have no cursor.
`--all` is not supported; inspect each page and continue explicitly.

Knowledge search defaults to the human search-card presentation; `--json`
returns the native envelope. Other navigation commands return JSON metadata
or bounded native read pages. Knowledge get defaults to `summary`. Use `--view outline` for headings and `--sections ID,ID` for specific content. Sections imply `--view content`. Overview accepts `--sections profile,progress,knowledgeMap,actions,openQuestions` and optional `--item-ids`. Keep the returned numeric snapshot version and filters fixed while paging.
Use `--budget-chars` for knowledge, overview, Record version reads and operation list. Check `mind schema METHOD --json` for each limit. Use `mind operation get ID` to verify one receipt.
