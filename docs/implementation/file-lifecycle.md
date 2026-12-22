# 文件管理分批交付记录

需求见[文件全流程](../requirements/file-lifecycle.md)，总议题 [#320](https://github.com/xuchen-cloud/project_mind/issues/320) 继续跟踪完整验收。以下第一批基线为 develop 1654f87，后续进展见文末。

## 第一批

| 议题与提交 | 实际行为及边界 |
| --- | --- |
| [#321](https://github.com/xuchen-cloud/project_mind/issues/321) WP01 · 0b6d9ad | 拖入仅在文件列表空白、复制区或就绪行的更新区生效。前端传入复制意图，原生缺省也复制。明确移入仍保留原生能力，本批没有移入按钮。无变化不回收。滚动、失去目标和切换后的旧落点不能提交 |
| [#322](https://github.com/xuchen-cloud/project_mind/issues/322) WP02a/b · 0463b21 | 独立路径事件等候 750ms 静默并复查长度、修改时间等文件信息，变化后重新计时。已登记目录文件按内容核验，保护未归档工作内容、待确认及已确认缺失的身份。重复事件同内容不增加版本。原文件超限后缩小可再次登记 |
| WP03a · 0463b21、7c520f5 | 从树中打开候选时显示旧位置并预填新位置。已确认缺失后旧路径再次出现文件也须核对。仅确认位置会核对实际快照与原归档，内容不同须单独确认。核对过程检查归属、工作区代次与取消。关闭对话框会终止后续打开，不会撤销已完成的原生操作 |
| WP04a · 7c84bc8 | 版本历史、比较及恢复展示命名和重要标记，区分最新归档与 Markdown 当前内容的保存状态 |
| WP05a · 1795c91 | 加号批量导入逐项结算并汇总。保留成功结果和回调，区分列表刷新失败。调用异常无法证明是否落盘，显示文件名、原因并提示先核对，不盲目重试 |

## 验证

在独立工作树静默运行。测试之间有重叠，数字不能相加作为去重总数。

- 原生变更至 0463b21，执行 `cargo test --offline --manifest-path src-tauri/Cargo.toml --lib -- db::project_directory_files:: project_file_maintenance::tests db::file_working:: db::file_drop:: db::file_versions::`。174 通过，4 个仅由父用例启动的崩溃子进程入口默认忽略。使用临时目录、数据库和回收适配器。工作区索引测试依赖项目指定的 Node 运行时以及 record、source worker，构建并暂存这两组资源后复测通过。
- WP01 拖放规则、服务和订阅验证 `vitest run FileDropSurface ProjectSidebar.test fileDropApi.test useFileDropTarget HomeProjectFiles.test ProjectDirectoryBrowser.test useWindowFileDrop file-drop-plan`，214 通过。后续修改的组件与新增用例在下方集成验证中覆盖。
- WP03a、04a、05a 执行 `vitest run useDocumentImportFlow ProjectFilePreviewLayer ProjectFileIdentityActions ProjectFileContent.test FileVersionMenu FileVersions.test MarkdownFileContent.test`，220 通过。保留原有工作区用例并增加部分成功、全部失败、刷新失败和上下文切换。
- 最终组件集成至 1795c91，执行 `vitest run FileDropSurface ProjectSidebar.test ProjectFilePreviewLayer ProjectFileIdentityActions ProjectFileContent.test HomeProjectFiles.test ProjectDirectoryBrowser.test ProjectOverviewPage.test HomeSidebarList.test`，347 通过。覆盖拖动中丢失目标和项目切换、跨间隙到达复制区、同路径复用及取消确认。`tsc --noEmit` 与 `git diff --check` 均通过。
- Standards 主审自查了原生意图绑定、权限、保存屏障与回执、文件锁和内容校验、异步取消、交互区域和列表遮罩。Spec 主审按 #321 与 #322 的验收逐项核对，修正了再次打开时绕过缺失保护、同路径工作区重新打开后继承旧候选、复制区间隙导致落点消失等问题。本批范围内无剩余阻塞发现。

## 首批交付时的后续验证与未交付项

- 静默窗口不保证第三方完成写入。首次全树扫描、目录级合并、超过 256 个待处理路径的溢出补扫，以及通知漏报，仍需单独处理。未确认缺失的同路径替换沿用现有外部编辑规则。尚未提供自动跟随、多候选选择、已移除入口或内容冲突副本。
- 后续包括目录落点、同名决策、可重试的逐项清单、双视图一致性、根事件增量刷新、历史来源及容量管理。保持 #320 打开。
- 本批没有启动应用窗口。DOM 和模拟 Tauri 事件不能证明 Finder 或 Windows 真实坐标、慢盘写入、文件管理器拖放中滚动、外部编辑器以及系统回收站行为。平台验收仍需单独记录。

## 后续工作包

| 记录 | 交付与验收边界 |
| --- | --- |
| [#327](https://github.com/xuchen-cloud/project_mind/pull/327) | [P0 异常恢复](file-recovery-p0.md)覆盖冷启动、目录变更、补查、外部冲突、唯一身份跟随、缺失和已移除找回。不能确定归属与身份时保留人工核对 |
| [#329](https://github.com/xuchen-cloud/project_mind/pull/329) | [立即保留版本和局部刷新](file-navigation-p1.md)覆盖未保存内容与根层事件 |
| [#331](https://github.com/xuchen-cloud/project_mind/pull/331)、[#334](https://github.com/xuchen-cloud/project_mind/pull/334) | [拖入结果](file-drop-results.md)和目录复制支持逐项核对，保留目录结构和空目录。同名需要明确处理，禁止静默覆盖 |
| [#344](https://github.com/xuchen-cloud/project_mind/pull/344) | 同归属文件可多选跨目录移动，保留文件 ID 和历史，重启核对中断日志。外部移入单独确认，目标提交后核对再回收。目录只复制。关闭进度不撤销已提交项，回收中断不重复回收 |
| [#353](https://github.com/xuchen-cloud/project_mind/pull/353) | 固定版本校验通过后可另存到工作区外的新位置，原件缺失仍可导出。架构版本 44 增加可空来源，旧记录不猜测 |
| [#356](https://github.com/xuchen-cloud/project_mind/pull/356) | 文件树和平铺共用名称、相对路径及标签过滤。记忆视图和展开目录。树中未登记文件仅匹配当前绑定已发现的内容，不为搜索全盘扫描 |
| [#347](https://github.com/xuchen-cloud/project_mind/issues/347) | 只读空间与版本预览按实际归属统计。物理文件去重并优先计入原件，工作副本按数据库正文长度另计。保护原因可重叠，缺失和不可用单列。全部版本保留，没有删除接口 |

各包的自动化范围和复测结果见对应 PR。真实 Finder、Windows 文件管理器、回收站、系统保存面板、外部编辑器与慢盘仍需实机验证。当前内部拖动不处理整目录、跨归属或需要复制后删除的跨卷移动。多个候选的集中选择和外部冲突的并排比较仍待后续验收。
