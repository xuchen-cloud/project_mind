# Mind CLI 可用性实测

2026-12-22，macOS arm64。关联 #106、#121 的 V5 本地 CLI 路径。基线为 `origin/develop` 的 `32f858f`。复用现有 Bridge、原生授权、版本检查和回执。验收目标是少启动进程、少传无关文本、批量操作可判断成功范围。未改 MCP、应用安装或发布流程。完整平台和模型验收另计。

## 任务和结果

在两个独立的临时原生 Workspace 中，每次创建 5 条中文待办。对新旧 debug 二进制各预热一次，交替测量 7 轮，计入进程启动、本地连接和读取，记录每轮任务的中位耗时。CLI 进程数可复现，AI 可以把多条命令写在同一次 shell 调用中，因此不能由进程数推算实际模型调用次数。

| 任务 | 旧版 | 新版 |
| --- | --- | --- |
| 按指定顺序读 5 条完整待办 | 5 次 `todo get ID`，两组中位数 43.7、47.3 ms | 1 次 `todo get 1 2 3 4 5`，11.3、11.2 ms，输出逐字一致 |
| 只要 5 个 ID | `todo list` 默认 142 token，plain 36，JSON 416–419 | `todo list --format ids` 为 10 token |
| 新建 5 条独立待办 | 5 次创建，分别提供正文和请求 ID | 1 次 `todo create`，5 份独立回执，原样重放未增加对象 |
| 完成 5 条父待办 | 逐条读基线并构造 update JSON | 1 次 `todo done`，内部逐条读取再按版本更新。重复完成跳过已完成项，reopen 后读回通过 |
| 60 条待办跨页读取 | 脚本维护游标与逐项命令 | `todo list --parents-only --all --format ids` 输出 60 个唯一 ID，`todo get - --json` 从 stdin 读回 60 项 |
| 混合批次中发生冲突 | 调用方自己分辨成功范围 | 更新、读取、旧版本更新、再次读取共 4 行。第 2 行看到新值，第 3 行退出码 5，第 4 行未执行，首项保留 |
| 内置 skill 首页 | 863 token | 641 token |

Token 使用 `gpt-tokenizer@3.4.0` 的 `o200k_base`，按实际 stdout 加 stderr 或整个 skill 文件计数。短样本包括“核对一月排期”“整理需求清单”“准备周报”“约评审会”“确认验收结果”。随机请求 ID 影响 JSON 长度。已有脚本若用管道只返回 ID，模型原本也能只接收 ID。多对象 get 的主要收益是减少进程和连接，完整正文仍占相同 token。测量未包含模型推理、应用冷启动或大文件提取。

## 选择最短路径

- 只统计数量用 `list --limit 0`。同类短内容用 `list --ids 44,45 --detail`，单页装得下时只有一次业务请求。按指定顺序、分行、长文续页用 `get 44 45`。每项仍由原生服务独立处理和鉴权。
- 筛选后批量读取用 [列表与管道](../../packages/dsh-assistant/skills/project-mind-cli/references/reading.md#multiple-objects)。需要父待办时加 `--parents-only`，避免子行动重复指向父 ID。会话列表的 ID 为字符串，使用 `session list --ids ... --detail`。
- 批量创建和切换状态参见 [Todo 短命令](../../packages/dsh-assistant/skills/project-mind-cli/references/todo.md#short-commands)。改笔记可直接传 `--body` 或 `--old` 和 `--new`。包含敏感内容或复杂引号时优先 stdin 或 UTF-8 文件，避免正文进入命令行历史。
- 跨类型请求用 [batch](../../packages/dsh-assistant/skills/project-mind-cli/references/batch.md)。输入上限 100 项、2 MiB，输出上限 8 MiB。预检只覆盖输入契约，业务校验在执行时生效。每行独立提交，遇错停。依赖前一步返回值的操作要先检查结果。批处理没有跨对象事务、条件分支或自动重试。

## 验证范围

1. `cargo test --locked --lib agent::bridge::` 与 `cargo test --locked --bin mind`（在 src-tauri 下）。初跑发现 Todo 参数错误被文件读取错误覆盖，修正校验顺序后复测 `agent::bridge::cli::`。其余未受影响的用例复用原结果。
2. 编译 `mind` 后运行 `node --test scripts/cli-usability.test.mjs`。真实二进制连接隔离 HTTP 测试服务，断言调用数量、连接复用、输入、输出、错误码、游标和帮助。另运行 `node --test packages/dsh-assistant/test/{mind-cli,mind-cli-shell,skills}.test.mjs` 检查绑定、shell 和 skill 加载。
3. 使用 [临时原生服务](../../src-tauri/src/agent/bridge/todo_write_tests.rs) 的 `manual_cli_contract_fixture` 运行上表。构建 record worker 后额外验证原生连接、二进制文件创建和下载、联系人拼音、笔记历史、文字编辑、重放与撤销。没有打开用户 Workspace 或应用窗口。

本机没有 PowerShell，相关 shell 用例跳过。Windows、正式安装包、真实模型自主选命令和大规模检索性能仍需单独验收。时间数据仅用于比较本次同机样本。

## 第二轮长记录与业务入口

本轮基于含文件多版本与目录监听调整的 `57984b5` 和首轮 CLI 变更。关联 #106、#121 的读取与操作能力，覆盖 #244 的会话列表参数和部分定时任务易用性，复用 #320 已交付的文件服务。范围限定在 CLI、检索证据、会话输入和使用文档。目录扫描、冲突处理、定时触发计算和编辑器仍由原有组件负责。验收要求是查询不逐篇取正文、预览不自动续页、旧版下载不跟随当前版、批量失败停止并保留回执。

### 先找证据，再决定是否展开

| 已知信息 | 首选命令 | 返回边界 |
| --- | --- | --- |
| 只知道关键词 | `mind record query '验收 日期'` | 标题和正文按词共同匹配。默认一页，最多 8 项。显示首处命中的 Markdown 行号及最多 240 字符。仅标题匹配时省略正文 |
| 已知行号 | `mind record preview 44 --line 901 --limit 3` | 从该行起，默认预算 2000 个序列化字符，超长行也只取一页 |
| 已知多个 ID | `mind record preview 44 45 --limit 2` | 每个对象一页。可从 stdin 接收最多 100 个 ID。预算逐项计算 |
| 已知块 ID | `mind record blocks get 44 BLOCK_ID` | 保留原生节点、树和版本。节点无法单独装入预算时明确失败 |
| 找多处匹配和上下文 | `mind grep --preview -Fn -C 1 '验收' record:44 file:9` | 逐页扫描，单行最多 240 字符，stdout 共 4000 字符，耗尽即停。单行仍受 1 MiB 输入上限约束 |
| 文件中定位 | `mind file query '验收'` | 只查可用索引。显示已有页码或段落、行范围，长段落围绕命中位置截取。缺失提取结果时不能据此判定没有匹配 |
| 提取文本或原始文件 | `mind file preview 9`、`mind file source read 9 --version 2`、`mind file download 9 --version 2 --out old.docx` | 分别读取提取文本首页、原始 UTF-8 文本单页、完整校验字节。下载目标必须为新路径 |

原来的 `list --query` 仍按标题筛选，`--content` 按正文筛选。普通 `get` 和 `grep` 保留完整流式输出。查询结果的 `markdownLine` 属于已保存 Markdown，不能当成块 ID 或纯文本行号。读取同一修订时传 `--revision`，写入基线取数字 `headRevision`。参见[查询和预览](../../packages/dsh-assistant/skills/project-mind-cli/references/reading.md#search-and-read)。

### 成本实测

编译后的 debug CLI 连接隔离 HTTP 服务。构造单行文本，依次拼接 10000 份“项目排期，”、一次“Deep命中”和 10000 份“交付计划。”。模拟每页 10000 个正文字符，查询返回一个命中和 240 字符摘录。按 `o200k_base` 统计 stdout 加 stderr。三个命令都能看见目标词。下表比较同一任务选用不同读法的代价，服务端耗时和模型工具调用次数未计入。

| 命令 | 业务请求 | 输出 token |
| --- | ---: | ---: |
| `mind record get 44 --limit 1` | 11 | 80059 |
| `mind record query Deep命中` | 1 | 216 |
| `mind grep --preview -Fn Deep命中 record:44` | 11 | 204 |

另用真实 SQLite 验证第 903 行的命中、单独标题命中、变更、权限、撤回与 3001 条记录冷查询。约 12 MiB 数据的一次本机 debug 查询为 58.5 ms，未计进程和连接开销。用临时原生工作区验证保存 Markdown 后的查询行号能直接用于预览，并验证创建文件、更新、列出版本、查详情和分别下载旧版与当前版，逐字节比对通过。未触碰用户工作区中的业务数据。第二轮 Skill 首页为 561 token。

### 其他业务入口与边界

- [文件版本](../../packages/dsh-assistant/skills/project-mind-cli/references/record-file.md#native-file-history-and-downloads)以已登记的 File ID 为入口。版本列表返回数字版本号和版本 ID，详情使用 ID。读源与下载使用版本号和内容哈希。参数齐备时跳过元数据请求，否则只查一个版本。目录监听由应用维护。CLI 不提供任意路径搜索、监听启动或冲突决策命令。
- [记录历史、知识与回执](../../packages/dsh-assistant/skills/project-mind-cli/references/navigation.md)支持版本列表、详情、差异、知识搜索和摘要、范围概览、当前连接的操作列表和单条回执。会话列表的 schema 去掉不支持的标签筛选，计数、标题和正文条件保持可用。
- [定时任务](../../packages/dsh-assistant/skills/project-mind-cli/references/scheduled-tasks.md)支持短命令创建、一次运行或删除多个指定任务。用隔离服务检查输入、批量回执和部分失败，没有触发实际任务。更新和暂停仍使用完整 DTO。触发时间预演、运行时错误分类等 #244 其余工作尚未交付。
- [混合批次](../../packages/dsh-assistant/skills/project-mind-cli/references/batch.md)复用注册方法。结构化补丁、撤销和高级筛选仍可用 JSON。涉及运行时版本和权限的失败只能在实际执行时判定。

### 第二轮验证记录

- CLI 与搜索改动运行 Rust 库测试，筛选 `agent::bridge::`、`source_record_search`、`source_search_index`、`source_search_paging`、`source_session_summary`、`db::file_reads`、`agent::record_blocks`、`agent::record_get`。293 项通过，9 项默认忽略。单独运行其中 6 项需要真实二进制或 worker 的测试并通过。另有 2 项二进制单测通过。
- 批量预览和原生查询读回断言补齐后，复测 CLI 和相关 source service 共 163 项、原生读回和文件版本 2 项。会话 schema 修改后复测 registry、read tests、MCP、命令帮助等 28 项。各组有重叠，不累加。未执行 E16 全量索引性能基准。
- 最终 `node --test scripts/cli-usability.test.mjs` 通过 29 项，跳过 2 项 PowerShell 7。助手绑定、shell 和 Skill 测试通过 47 项、跳过 2 项。精简 Skill 与调整会话契约后复测 Skill 和会话清单共 27 项。Skill 校验器、相对链接及锚点检查通过。
