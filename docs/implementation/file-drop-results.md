# 文件拖入的批次结果

交付 [#330](https://github.com/xuchen-cloud/project_mind/issues/330)，关联 [#320](https://github.com/xuchen-cloud/project_mind/issues/320) 的 WP05b。依赖 [异常恢复](file-recovery-p0.md) 和既有原生拖放批次回执。

- 混合结果只提示一次。用户可在文件区查看逐项结果，关闭、切换树和平铺后仍可在本次会话处理。确认中可关闭。结束后主动清除已完成记录，保留未确认项。
- 只有回执未知、释放失败或刷新失败才允许重试。复用原请求、目标、工作区代次及批次，避免再次复制成功文件。明确拒绝项显示原因。不同项目和代次隔离。
- 非目标包括跨进程持久化、目录拖放与显式移入。验证服务批次、文件区 DOM、视图切换、工作区变化、类型及差异。

## 验证与边界

基线 develop 57984b5。完成回执的批次可手动清除，新的批次会替换无异常的旧结果。仍有待确认项的批次独立保留。结果仅在当前应用的查询缓存内，工作区重开不允许重投旧请求。明确拒绝需要先处理原因再重新拖入。加号导入不复用拖入的回执。

- `vitest run --maxWorkers=3 FileDropSurface FileDropResults fileDropApi.test useFileDropTarget ProjectSidebar.test HomeProjectFiles.test useWindowFileDrop file-drop-plan` 共 10 个文件 165 项通过。
- 增加工作区信息读取失败后重试和切换归属后忽略迟到结果的回归。受影响的 `vitest run --maxWorkers=3 FileDropSurface ProjectSidebar.test HomeProjectFiles.test` 共 5 个文件 101 项通过。未变更的服务和组件用例复用之前的结果，计数有重叠。
- `tsc --noEmit` 和 `git diff --cached --check` 通过。Standards 自查了冻结请求、归属与代次、单批重入保护、对话框退出及列表滚动遮罩。Spec 自查了逐项结果、混合成功、释放失败、重复操作、清除及切换视图。无原生改动，复用 #325 原生测试，没有打开应用窗口。
