# DSH 升级与旧程序独立回退演练（#348）

关联 [#348](https://github.com/xuchen-cloud/project_mind/issues/348)、[方案 C #326](../requirements/dsh-host-c.md)，依赖已合并的 #333。代码基线为 `961a7d72`。本包只增加演练测试，不修改生产运行时、更新器或发布配置。

交付行为：旧程序停止写入后，复制整套测试资产；新版只在副本读取历史，开放写入前模拟候选进程崩溃，独立启动旧程序；新版写入后保存完整新版分支和增量摘要，另建旧版恢复分支，拒绝把旧快照复制进已有新版目录。非目标是自动合并不同版本数据、覆盖真实用户目录、开放第三方插件、Windows、签名安装包或 F 全阶段交付。

## 验证对象与边界

- 旧生产源码从 Git `0029eac` 导出，运行入口 SHA-256 固定为 `884f2b10d8035c9ee977d3db2ddd4d110d3509d44d5fe06db2d5916bb46d6cf5`；真实 DSH `0.2.0-rc.2`。
- 新生产源码为本包基线锁定的 DSH `0.3.0-rc.4`，两边都运行真实 Node 子进程、认证交换、HTTP RPC、会话持久化及旧格式迁移。复用已有测试 transport，不替代生产业务模块。
- 模型为 `startLocalProvider` 提供的回环 HTTP/SSE 确定性模型替身，不使用在线服务或真实模型凭据。测试不是模型质量或权重推理验收。
- 全部业务数据由用例在系统临时目录创建，子进程 HOME、XDG 目录、profile、会话目录和技能目录隔离；不打开应用窗口。项目真实目录在同一临时根目录内。
- 快照包括运行时实际生成的 profile、会话、凭据、投影/注册存储及技能符号链接，也加入合成附件、空插件锁和一个关闭后的 SQLite 关联资产。SQLite 仅证明关联资产随快照逐字节保全，不验证 Mind 生产数据库 schema 升级；空锁不代表插件兼容性验收。
- 故障注入边界准确为：候选进程已完成升级并能只读查询历史，但尚未开放新请求写入，此时 `SIGKILL`。旧程序从另一份成套备份恢复，能够继续生成。没有声称覆盖迁移内部每一条指令的断电，也没有验证正在复制中的快照能用于恢复。

## 可复现命令

在专用干净工作树中，用清单要求的 Node `24.24.0`，确认没有监听式 `tauri dev`。所有安装只针对专用工作树，不在用户运行中的应用目录安装。以下 `npm ci` 会准备锁定依赖和旧版既有 postinstall 补丁；不改变仓库源码。

```sh
node --version
npm --prefix packages/dsh-assistant ci --no-audit --no-fund
mkdir -p .rehearsal/old
git archive 0029eac packages/dsh-assistant | tar -x -C .rehearsal/old
npm --prefix .rehearsal/old/packages/dsh-assistant ci --no-audit --no-fund
node --test packages/dsh-assistant/test/upgrade-rehearsal.test.mjs
MIND_REHEARSAL_OLD_ROOT="$PWD/.rehearsal/old/packages/dsh-assistant" \
  node --test packages/dsh-assistant/test/upgrade-rehearsal.integration.mjs
```

旧版目录必须是隔离导出树，不能传真实安装或用户数据目录。不设置 `MIND_REHEARSAL_OLD_ROOT` 时，集成用例明确跳过，日常全量集成测试不会擅自安装或启动旧版本。普通单测始终运行。`snapshot` 工具仅供测试中已停止写入的目录使用，目标存在立即失败，不是生产恢复 API。符号链接记录链接值且原样复制，不读取其目标内容。

这次为节省磁盘和网络，使用 APFS `cp -cR` 克隆已安装依赖：旧版取原 rc.2 安装的 assistant 和根依赖，新版取 #333 已验证 rc.4 工作树的对应依赖。克隆目标全部在本包专用工作树；没有对源依赖运行安装、补丁或写入。归档旧源码而非复用原程序目录；用例会核对旧入口摘要和两边实际 `dsh-base` 版本。复现时可用上述 `npm ci` 代替本机克隆。

## 断言与证据

快照单测先运行得到缺失 helper 的红灯，再实现；实现期间发现 `fs.cp` 对预创建目标目录的 `errorOnExist` 行为，修正为先独占创建目标，再逐项复制。真实旧 runtime 首次因根目录 hoisted 依赖缺失失败，补齐隔离依赖；随后发现真实技能目录使用符号链接，增加记录和原样复制，未放宽历史或数据断言。

最终针对性验证只覆盖新增快照 helper 和真实进程演练，没有重复已有前端/Rust/全量测试：

- `node --test packages/dsh-assistant/test/upgrade-rehearsal.test.mjs`：1 通过；验证文件字节、相对符号链接与拒绝覆盖，写入后旧备份不变。
- 设置 `MIND_REHEARSAL_OLD_ROOT` 后运行上述集成命令：1 通过；macOS arm64、Node 24.24.0、rc.2 → rc.4，快照 15 项。
- 旧版生成有固定标题的真实会话并停止；新版保留同一 Session ID、标题、旧提问和回复，无模型的 history-only 模式可读取。
- 新版候选进程收到 SIGKILL，确认实际退出信号；从备份另建旧版分支，旧版独立启动并成功追加回复。
- 新版追加新提问、正常停止、以 history-only 重启，旧提问及新提问均可搜索。试图用旧快照写入已有新版目录被拒，拒绝后新版文件摘要不变。
- 完整新版目录导出到 `preserved-new`，另导出 `increment-export.json`（会话 ID、增改和删除路径、前后文件摘要）；检查其中含真实压缩会话记录。旧版在另一个恢复分支正常生成，不修改导出的新版分支。
- 末尾核对旧原件及冻结备份全部摘要未变，附件字节未变。所有运行目录、导出和本地服务在测试结束后清理；测试中的“保留两边”在清理前完成断言，不持久保留任何模拟用户数据。

实际恢复有新写入时应保留两套程序和两份完整数据，先导出及人工核对增量再决定业务恢复方式。此测试没有让旧程序读写新版分支，也没有提供跨版本自动合并。真实升级开放仍须按方案 C 补齐 Windows 干净安装、正式分发与签名、真实插件冲突、生产关联数据库及迁移内部断电等独立验收。
