# AI 工作上下文

本目录实现[工程契约](../../../docs/requirements/ai-work-context-engineering-spec.md)中的共享领域服务、权限边界与适配器。交付状态及验收条件见[执行计划](../../../docs/requirements/ai-work-context-delivery.md)。

## 当前接入路径

GUI 的原生功能通过 Tauri 命令进入当前 Workspace 的共享服务。独立 Pi Host 与旧原生会话、run 执行及 Pi 历史读取接口已移除；来源读取、Overview/知识、Record/Todo/File 成果与收据服务保留后端和 CLI/MCP 调用路径；Workspace 和 Project 聊天由 `dsh_assistant.rs` 与独立 DSH runtime 承载，共用内容 Tab 与分栏，尚未接通这里的全部业务工具。知识/记忆 GUI 没有挂载，旧面板已清理；每项能力按交付计划区分内部服务、产品接入和平台验收。`RequestContext`、`ScopeGrant` 与 Workspace generation 在服务边界验证，不从模型或外部请求直接反序列化。对象读取与写入还需按存储中的真实归属、版本和排除策略复核。

本机外部调用路径为：

```text
mind CLI
  → 应用数据目录中的 agent-bridge.json（实例、端口、协议版本）
  → FileCredentialStore 从应用本地数据目录读取连接 secret
  → 127.0.0.1 HTTP JSON bridge
  → 当前应用内的连接 grant 和 Workspace binding 校验
  → 同一 Workspace 数据库与共享领域服务
```

连接 grant 在 Workspace 数据库保存范围、操作权限、凭据摘要与 `localCredentialVersion`。应用与 CLI 共用 `FileCredentialStore`，在 `local_data_dir()/connection-credentials` 按 Scope Grant ID 保存明文 token，原子持久化并同步。Unix 目录/文件权限为 `0700`/`0600`，Windows 使用应用数据目录继承的 ACL；同一 OS 用户下能够读取该目录的进程也能读取 token，不提供钥匙串隔离。

依据 [ADR-0011 的 2026-10-31 决策](../../../docs/adr/0011-open-workspaces-without-a-user-password.md)，不读写或删除旧钥匙串条目，也不以钥匙串回退。runtime 启动时对启用且未撤销的旧版本 `0` 授权先持久化新 token，再以 SQL CAS 轮换数据库哈希并标记版本 `1`；文件写入后、数据库提交前中断，重试复用待提交 token。授权身份、范围、权限和回执保留，旧 token 在数据库轮换后失效；已迁移凭据缺失或损坏显式失败，不静默再生。迁移与重启验收范围见 [#286 实现记录](../../../docs/implementation/passwordless-connections-286.md)。

bridge 仅监听本机随机端口，发现文件不存 secret。CLI 通过 `--workspace` 指定的规范路径握手取得 binding，后续调用固定该 binding；Workspace 关闭、重开或切换不会自动转到新 Workspace。每次调用重新核对 grant，撤销和停用随即生效。CLI 不另开数据库，也不自动启动模型。

## 模块职责

| 位置 | 职责 |
| --- | --- |
| `models.rs`、`errors.rs`、`access.rs` | Scope、Workspace binding、统一响应、授权与对象归属边界 |
| `repository.rs`、`service.rs`、`context.rs`、`tools.rs` | 共享读取、上下文 DTO、业务工具定义与预算 |
| `sessions.rs`、`runtime.rs`、`outputs.rs` 等 | 会话、run、来源与成果服务；实际开放范围由各适配器决定 |
| `connections.rs`、`bridge/credentials.rs` | 连接 grant DTO 与 `FileCredentialStore` 私有文件凭据存取 |
| `bridge/protocol.rs`、`bridge/transport.rs`、`bridge/dispatch.rs` | 本机协议、HTTP 边界与当前应用服务分发 |
| `bridge/client.rs`、`bridge/cli.rs`、`bridge/registry.rs`、`../bin/mind.rs` | 本机客户端、参数/JSON 输出、外部方法注册和命令入口 |
| `capabilities.rs` | 共享能力的实现状态；不等同于外部 bridge 的可调用清单 |

## AI 常用 CLI 操作

内置 shell 已注入连接和默认范围。先按任务选择返回量最小的命令。详见 [CLI skill](../../../packages/dsh-assistant/skills/project-mind-cli/SKILL.md) 和 [可用性实测](../../../docs/technical/mind-cli-usability-20261222.md)。

| 任务 | 命令 |
| --- | --- |
| 查长记录的命中行 | `mind record query '排期'`，只读一页，正文命中时显示 Markdown 行号 |
| 从第 901 行预览三行 | `mind record preview 44 --line 901 --limit 3`，超长行仍限制在一页 |
| 指定记录和文件，找多处命中 | `mind grep --preview -Fn -C 1 '排期' record:44 file:9` |
| 找文件证据、预览提取文本 | `mind file query '排期'`、`mind file preview 9` |
| 查版本并导出历史文件 | `mind file versions list 9`、`mind file download 9 --version 2 --out old.docx` |
| 查此次连接的操作回执 | `mind operation list --limit 5` |
| 只数未完成的父待办 | `mind todo list --status unfinished --parents-only --limit 0` |
| 按原生顺序读多条短笔记 | `mind record list --ids 44,45 --detail --all` |
| 按指定顺序逐篇读前八行 | `mind record get 44 45 --limit 8` |
| 导出筛选结果的 ID | `mind file list --tag '合同' --all --format ids` |
| 新建两条待办 | `mind todo create '核对排期' '整理周报' --request-id plan-1` |
| 完成多条父待办 | `mind todo done 12 13 --request-id close-1` |
| 批量更新期限 | `mind todo update 12 13 --due-date 2027-01-08 --request-id plan-2` |
| 完成一个子任务 | `mind todo update 12 --edit-child 8 --child-status finished --request-id child-1` |
| [记录块](../../../packages/dsh-assistant/skills/project-mind-cli/references/blocks.md)增补预览 | `mind record patch 44 --append-block --body '结论' --base-revision 7 --dry-run` |
| 文件内容替换 | `mind file patch 9 --old '原文' --new '改文' --expected-version 2 --expected-hash "$HASH" --request-id file-1` |
| 恢复历史版本 | `mind file restore 9 "$VERSION_ID" --expected-version 3 --expected-hash "$HASH" --request-id file-2` |
| 撤销操作 | `mind operation undo "$OPERATION_ID" --base-revision 4 --request-id undo-1` |
| 同一记录原子混合修改 | `mind record patch 44 --base-revision 7 --replace-block "$A" --markdown '## 进展' --then --append-block --copy-block "45:$B" --dry-run` |
| 查看未来五次触发 | `mind schedule preview --start-date 2027-01-01 --time 09:00 --repeat weekdays` |
| 核实写请求 | `mind schedule receipt move-1` |
| 改定时任务 | `mind schedule update "$TASK_ID" --time 09:00 --request-id move-1` |
| 混合批次 | `mind batch -- record query '进展' :: todo list --status unfinished` |
| 批量失败恢复 | [短命令与原生 JSONL 输入](../../../packages/dsh-assistant/skills/project-mind-cli/references/batch.md) |

示例 ID 仅供说明。实际写入要选定授权目标和唯一请求 ID，按回执核对。批处理按顺序执行，遇错停止，已提交项保留。每个写入目标继续使用原生鉴权和版本约束。

`record patch` 内的 `--then` 共用同一记录和基线版本，成功后只保存一个版本。每个目标、插入锚点或追加位置只能出现一次。多段追加可用 `--markdown-file -`。确认预览后改用 `--request-id` 提交。

`doctor` 与 `connection status` 的 `currentSession` 由内置执行租约确定。外部连接返回 `null`。定时任务预览和回执使用 `schedule.read`，不会手动执行任务。默认列表省略提示词，`--json` 保留完整任务。创建成功、消息送达和 AI 完成分别验证。详见[定时任务](../../../packages/dsh-assistant/skills/project-mind-cli/references/scheduled-tasks.md)。

## 当前外部调用范围

`mind --version` 和 `mind --help` 可离线使用。`mind capabilities --json` 区分共享能力清单与 bridge 已注册方法；共享能力的 `implemented` 只表示内部服务状态。`mind schema project.list --json` 与 `mind schema context.get --json` 从请求 DTO 生成参数 schema，与 MCP 工具发现共用。

运行中的应用可通过 `mind doctor --workspace PATH --connection ID --json` 检查连接；`mind project list` 和 `mind context get` 使用相同的 Workspace/connection 参数执行真实读取。`context get` 在没有默认范围时需选择 `--project ID` 或 `--workspace-scope`，可指定 query 与字符预算。JSON stdout 使用统一响应 envelope，诊断写入 stderr。连接 ID 只是索引，不是 secret。

bridge 可调用方法以 [`bridge/registry.rs`](bridge/registry.rs) 的实际注册为准；用 `mind capabilities --json` 查询当前方法、`mind schema METHOD --json` 查询对应 DTO，不以固定方法数量或本页示例推断完整范围。当前包括上下文/来源、Record/Todo/File、引用、历史/收据、通讯录和定时任务等方法，各自要求明确的操作权限。历史列表、比较和收据读取均有预算/分页；Record 版本 get 返回精确 source 目标，正文沿用 `source.read`。每个存储阶段重新核验当前连接和 Workspace binding。

`mind record get ID (--project ID | --workspace-scope) [--revision HASH] [--cursor TOKEN] [--budget-chars N] --workspace PATH --connection ID --json` 读取已提交 Record 正文；也可用 `record get --input-file PATH|-` 传 `record.get` 的完整 DTO。它和 `source.read` 共享 SourceReadPage、来源修订及分页，默认 4000、最多 12000 字符；继续阅读时传回 nextCursor，可同时固定返回的 SourceRef.revision（不同于正文 bodyHash）。JSON 每个 ID 只返回一页，按 nextCursor 续读。普通文本和 Markdown 自动续页。窗口读完看 rangeComplete，全文读完看 complete。需要块身份与修改基线时仍用 `record blocks get`。

`mind reference list --kind record|todo|file|quick_note --id ID --direction incoming|outgoing (--project ID | --workspace-scope) [--cursor TOKEN --limit N --budget-chars N] --workspace PATH --connection ID --json` 查询当前原生入链/出链；也支持 `--input-file PATH|-`。默认 20、最多 50 项，整个响应默认 4000、最多 12000 字符。引用两端都须允许来源读取，隐藏对象不返回身份或计数；Record 附件属于出链，File 正文本身不解析引用。原生 token 与 canonical 引用边共用实际对象身份，不把知识来源依赖当作正文引用。返回空 items 但 complete=false 时仍须按 nextCursor 续查；数据或授权范围变更后旧游标返回 SOURCE_CHANGED，需重新开始。超大旧正文明确报预算错误。

新增命令接受 `--input-file PATH|-`，JSON 内容与 `schema METHOD` 相同，CLI/HTTP JSON 输入最多 2 MiB；本地路径不发给服务端。可用 `mind search QUERY --project ID ... --json` 直接搜索来源，其余复杂选择及 cursor 放在输入 JSON 中。旧 Pi `session.search` 和 `session.messages.read` 不再开放，当前聊天历史由 DSH 管理；历史数据库保持原样。

`mind mcp serve --workspace PATH --connection ID` 基于固定 `rmcp 3.5.1` 提供 stdio 初始化、协议协商、工具发现和调用，初始协议兼容基线为 2025-11-25。stdout 仅承载 JSON-RPC，诊断发往 stderr；连接始终使用握手时的 Workspace binding。设置可复制不含 secret 的 MCP JSON 配置，command 为检测到的 CLI 绝对路径。其他尚未注册的共享工具不会因内部服务存在就授予外部连接，其他 dry-run 仍按后续子包推进。

设置预设已接通：默认「Workspace 协作」授予 Workspace 直属内容和所有当前未归档 Project（`workspaceContent: true`、`allProjects: true`），每次认证动态纳入新 Project；「单 Project 协作」仅授予所选 Project，「只读」覆盖同样的动态范围但无写权限，「自定义」使用显式 Project 子集及可选 Workspace 内容。会话依据 `session.read` 始终单独选择；任意历史版本恢复权限只在自定义预设中可选。旧 JSON 和旧 grant 的 `allProjects` 默认为 false，原有显式范围不会自动扩张。

新建连接使用 [`ConnectionCreateInput`](connections.rs)，接受 Workspace 内容、Project 集合、`allProjects` 与显式操作权限，不接受 `objects`；当前设置不提供新建对象限制 grant 的入口。返回的 `ConnectionGrant.objects` 仍兼容旧授权：`null` 或缺省保留范围授权语义，已有对象列表继续参与对象白名单检查，不能据此扩权。对象读取仍须核对真实归属、归档、来源排除与撤回状态；对象限制授权不能使用范围级上下文读取，部分写入路径也会明确拒绝此类旧授权。兼容字段不表示所有当前方法均支持对象限制 grant，具体以服务授权检查为准。

## Record 写入与撤销

设置中显式选择创建、块修改、历史恢复或本连接撤销权限，已有只读连接不会自动获得写权限。原生编辑器有未确认预览或正在提交时，外部修改会明确失败；成功提交沿用不可变版本、CAS、收据和应用变更通知。

写命令仍通过 `--input-file PATH|-` 接收实际 DTO。`record.patch` 使用已有包含 `requestId` 的补丁；其他写方法使用 `{ "requestId": "稳定请求 ID", "input": { ... } }` 包含对应原生输入。`schema METHOD` 给出完整字段。CLI 和 MCP 都把该 ID 用作原生幂等身份；CLI 另传 `--request-id` 时必须一致。成功结果包含 `result` 与 `operation`，可直接取得撤销基线。同一 ID 重试不重复写入，不同内容不能复用成功请求的 ID。

`record.create` 的 `input` 接受 canonical `document` 或 `markdown`，二者只能选一。Markdown 经过原生初始化后与文档创建共用元信息、引用、资产校验和提交事务；幂等收据绑定原始 Markdown 与稳定 `requestId`，相同 ID 不能换正文。`record.create.preview` 对两种输入均要求 `content.create` grant，无需 mutation `requestId`；它返回作用域、规范化标题/标签及限长文本，不创建持久对象、版本、收据或事件。预览文本默认 4000 字符、最多 12000 字符；正式创建仍重新校验授权和输入，预览不保证提交成功。

Markdown 快捷命令为 `mind record create --title TITLE --body-file PATH|- (--project ID | --workspace-scope) --request-id ID --workspace PATH --connection ID --json`；加 `--dry-run [--budget-chars N]` 转为 `record.create.preview`，预览时可省略 `--request-id`。正文按 UTF-8 在本地读取，最多 1 MiB，路径不传给服务端；`--input-file PATH|-` 的既有 JSON 创建入口保持可用，也可搭配 `--dry-run` 预览，完整 DTO 以 `mind schema METHOD --json` 为准。CLI/HTTP JSON 输入仍限 2 MiB。

`record.patch.preview` 对已保存的 canonical Record 计算临时补丁预览，要求同一个 `record.patch` grant，但无需 `requestId`。CLI 用 `mind record patch --patch-file PATH|- --dry-run [--budget-chars N] --workspace PATH --connection ID --json`；`--patch-file` 接收原生 RecordPatch JSON，正式提交保留其中的稳定 `requestId`，预览时可省略。既有 `record.patch` JSON 调用仍可用。预览返回 `baseRevision`、`baseBodyHash`、创建/删除/规范化计数、`noChange`、`previewText`、`fullTextChars` 和 `previewTruncated`；文本预算默认 4000 字符，最多 12000。它不初始化或刷新编辑器，不写版本、收据或事件；worker 返回后再次核对 CAS、来源及引用授权。预览不是提交保证，正式提交仍重新检查当前版本，也不新增 GUI 确认流程。

`operation.get/list` 只返回本连接的收据；修改撤销把修改前内容保存为新版本，历史恢复本身也可按收据撤销。新建撤销只撤回可见性，`operation.restore_created` 恢复同一对象。撤销不能覆盖后续人工修改，也不能作用于其他连接或内置任务的操作。CLI 命令为 `operation restore-created`，MCP 名称为 `mind_operation_restore_created`。

历史恢复可用 `mind record restore --id ID --version VERSION_ID --base-revision N (--project ID | --workspace-scope) --request-id ID --workspace PATH --connection ID --json`。`VERSION_ID` 是历史列表返回的版本身份，不是版本序号；恢复保存为新版本，重复请求返回同一结果。它要求明确的 `record.restore` 权限，Workspace/单 Project 协作预设不自动授予该权限。完整 JSON 入口仍保留。

## Todo 写入与恢复

`todo.create` 使用原生内容、优先级、日期、标签及子行动字段；`todo.update` 使用实际 Todo 对象、`expectedRevision` 和现有 mutation 类型。所有 `dueDate` 字段都必须出现，可为日期字符串或 `null`。连接使用稳定请求 ID 幂等，CLI/MCP 与 Record 写入共用请求身份约定；内置 Run 的 dedupeKey 保持独立。原生 Todo 提交、不可变字段快照、GUI revision、子行动身份及原子收据由同一数据库服务维护，不创建虚构 Run 或成果候选。

简单文本 Todo 可用 `mind todo create --body-file PATH|- (--project ID | --workspace-scope) --request-id ID --workspace PATH --connection ID --json` 创建；可加 `--priority VALUE` 和 `--due-date YYYY-MM-DD`。不指定时优先级为 `not_urgent_not_important`、`dueDate` 为 `null`，标签和子行动为空。复杂字段仍用 `--input-file` 传完整 DTO。`mind todo update --patch-file PATH|- --workspace PATH --connection ID --json` 把现有带 `requestId` 的 wrapped mutation JSON 作为输入，和 `--input-file` 互斥。

修改撤销生成新 revision 并恢复原字段和子行动；新建撤回仅改变可见性，`operation.restore_created` 恢复原对象。目标和引用按实际范围、归档、排除及撤回状态授权，持久连接在提交边界重查；旧版 GUI 写入与连接修改通过同一 revision 检出冲突。来源历史的 GUI 权限保持原样，撤回或排除后的模型来源读取仍被拒绝。

## File 写入与上传

外部方法为 `file.create`、`file.patch`、`file.update`、`file.version.restore`、`file.content.begin/chunk/complete/status`；其中 `status` 只读。`file.update` 和历史恢复分别要求连接显式授予 `file.update`、`file.restore`，旧只读连接不自动扩权。七个写方法均以 `{ "requestId": "稳定请求 ID", "input": { ... } }` 包装实际原生 DTO；`status` 只接受阶段票据 ID。`mind schema METHOD --json` 可查看精确输入。外部请求 ID 不得以原生恢复保留前缀 `fileundo:`、`filechainundo:`、`creationundo:` 开头；普通 ID 及 `output:` 前缀可用。

创建、精确文本补丁、完整替换和历史恢复共用原生 CAS、File Version、journal、恢复及操作收据，成功重放使用相同请求 ID，不构造内置 Run。上传阶段只处理字节和原生票据，不让服务端读取客户端路径；`file.content.complete` 校验长度/hash 并使票据可提交，本身不创建新版本。版本响应不向外部连接暴露 GUI 使用的绝对 `versionPath`。文件最大 100 MiB，每块最大 1 MiB，阶段票据有效期 10 分钟；base64 块仍受 2 MiB 的 HTTP/CLI JSON 输入上限约束。

`mind file upload --input-file target.json --body-file PATH --request-id ID --workspace PATH --connection ID --json` 在 CLI 本地读入字节并执行 begin、status、chunk、complete、update。`target.json` 使用 `{ "object": { ... }, "expectedVersionNumber": 1, "expectedContentHash": "sha256:…" }`，绑定真实 File 对象及预期版本/hash；`--body-file` 支持路径或 `-`（stdin）。相同 ID 重试会使用稳定的阶段 ID，从已接收字节续传；若最后一个短块已收到，可直接继续 complete。阶段过期时只尝试原始最终 `file.update` 收据：已提交可返回同一结果，未提交则明确失败。CLI 不把本地路径传给服务端。

File 可直接归属 Workspace 或一个 Project，工作区普通文件保存在 `files/`；两种归属复用相同身份、版本与收据服务，单 Project 连接不能访问 Workspace File。文本 File 可用 `mind file create --name NAME --body-file PATH|- (--project ID | --workspace-scope) --request-id ID --workspace PATH --connection ID --json` 创建；复杂创建仍用 `--input-file` 提供完整 DTO。`mind file patch --patch-file PATH|- --workspace PATH --connection ID --json` 接受既有带 `requestId` 的 wrapped mutation JSON，与 `--input-file` 互斥。Todo/File 创建的 `--body-file` 在 CLI 本地按 UTF-8 读取，保留字符与换行，路径不会传到服务端；正文和生成的请求 JSON 均受 2 MiB 上限约束。二进制或较大 File 继续使用上述字节上传流程。

完整替换也可直接使用 `mind file update --id ID --source-file PATH|- (--project ID | --workspace-scope) --expected-version N --expected-hash HASH --request-id ID --workspace PATH --connection ID --json`。版本与 `sha256:…` hash 从 File 版本读取取得，Workspace 身份由连接握手补齐；文件在 CLI 本地读取，复用同一 100 MiB 分段上传、续传和收据流程。便捷参数与 `--input-file` 互斥，旧 JSON/`file upload` 入口保持可用。

## 桌面安装包中的 CLI

正式构建使用 `npm run build:tauri -- --target <Rust target triple>`；两个发布 workflow 使用相同的 `src-tauri/tauri.release.conf.json`。release 钩子在既有后端资源准备之后执行 `prepare:cli`，按同一 target 构建 `mind` 并交由 Tauri externalBin 打包。独立暂存命令为 `npm run prepare:cli -- <Rust target triple>`。开发/测试基础配置不要求发行用 sidecar，`npm run tauri build` 的基础配置不包含该 CLI；发行必须采用上述 release 入口。

CLI 在应用可执行文件同目录检测，设置复制其绝对路径及 MCP 配置。设置另提供显式的用户级终端命令安装、更新和卸载，事先显示命令及将修改的 PATH 配置位置。Unix 安装 `~/.local/bin/mind` 链接；bash 修改 Linux 的 `.bashrc` 或 macOS 的 `.bash_profile`，zsh 使用 `ZDOTDIR` 下的 `.zshrc`，fish 写专用 `conf.d` 文件。Windows 复制到应用数据目录的 `cli/mind.exe`，调整当前用户的 `HKCU\Environment\Path` 并通知环境变更。已有 PATH 项不重复添加；未知 shell 不猜测启动文件，而显示手动配置提示。安装收据限定应用可更新或卸载的命令及受管 PATH 内容，发现同名外来命令或被改写的受管配置会报冲突并保留用户修改。卸载不要求原打包 CLI 仍存在。Linux 已验证暂存和 Tauri 构建脚本的 sidecar 复制；macOS/Windows 最终签名、安装落位和干净安装仍须目标平台验收。

## 不应绕过的边界

- QuickNote 是用户缓冲区；AI Overview 与知识、会话记忆、Record 成果分别保存在各自的数据模型中。
- GUI grant、Pi run grant 与外部连接 grant 来源不同，不能把一个适配器的授权转给另一个适配器。
- Workspace 内容权限不隐式授权所有 Project。外部调用按连接保存的显式 Project 集合或独立 `allProjects` 动态范围及操作集过滤，不能相信请求参数自报的归属。
- `capabilities.implemented` 不代表 CLI/MCP 可用。外部方法以 `bridge/registry.rs` 与服务端分发的实际注册为准。
- Agent Host 不进入 Vite 依赖图；目标平台与真实模型验收状态以交付计划为准。

## 验收

当前工作包和平台验收结果见[执行计划](../../../docs/requirements/ai-work-context-delivery.md)。执行计划保留此前 CLI 安装、对象授权、搜索/引用过滤、前端定向验证，以及生产 CLI 与真实 Linux 系统凭据链路的指定对象读写/撤销/重放历史证据；其中旧系统凭据结果不代表当前 FileCredentialStore 已完成同一平台矩阵。当前私有文件凭据、迁移与真实 CLI 的验证范围见 [#286 实现记录](../../../docs/implementation/passwordless-connections-286.md)，其 macOS 重启验证不等于完整 GUI 或 Windows 实机验收。macOS/Windows 最终原生实包及真实模型仍按执行计划单独验收。

MCP SDK 依据：[Rust SDK](https://github.com/modelcontextprotocol/rust-sdk)、[rmcp 3.5.1](https://docs.rs/rmcp/3.5.1/rmcp/)、[MCP 2025-11-25 lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)。工具参数来自与 CLI 相同的 Rust DTO schema；连接授权仍由应用服务执行，工具提示本身不授予权限。
