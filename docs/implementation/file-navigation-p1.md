# 文件管理 P1 第一批

交付 [#328](https://github.com/xuchen-cloud/project_mind/issues/328)，关联 [#320](https://github.com/xuchen-cloud/project_mind/issues/320)。依赖 [P0 异常恢复](file-recovery-p0.md) 和既有工作内容归档命令。基线为 develop 4cffc57。

| 工作包 | 交付和验收 | 范围及非目标 |
| --- | --- | --- |
| WP04b | Markdown 和 Office 当前内容可立即保留版本。先完成保存，核对会话与版本，内容不变不增加版本。失败可关闭、重试，等待保存时关闭菜单不会触发后续归档 | 版本菜单和编辑页组件回归，复用原生工作内容测试。不改变存储格式、来源及导出 |
| WP06a | 根层文件变化时，100 个无关子目录不产生逐一读取。删除父目录会隐藏后代，恢复后可补查。手动刷新和权限失败保护保留 | 导航刷新、文件视图回归。筛选和目录拖入单独跟踪 |

## 验收结果

- 在编辑页打开“当前内容”菜单，选择“立即保留版本”。归档成功显示版本号，内容相同时提示保留原版本。等待编辑器保存时可按 Escape 关闭，已发出的保存按原有规则完成。只读版本没有归档入口。回执与保存修订或摘要不符时提示重新核对。
- 根层单文件事件在包含 100 个无关子目录的导航测试中只发起 1 次目录读取。此前已有子文件丢失也不会扩大读取范围。父目录消失后记录能证明它重现的上级目录，重现后只核对受影响的路径。读取失败保留上次结果。
- 先补失败用例，再执行 `vitest run --maxWorkers=3 FileVersionMenu ProjectFileContent.test useFileNavigationRefresh.test HomeProjectFiles.test ProjectDirectoryBrowser.test`，6 个文件 280 项通过。`tsc --noEmit` 与 `git diff --cached --check` 通过。原生归档和监听接口未改动，复用 #325 结果。
- Standards 自查了工作区与会话绑定、提交后响应、取消和错误重试。Spec 自查了保存顺序、只读状态、重复归档、目录读取范围和失败保留。验收范围是组件与服务接口，未启动应用。
