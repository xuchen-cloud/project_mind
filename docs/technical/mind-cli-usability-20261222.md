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
