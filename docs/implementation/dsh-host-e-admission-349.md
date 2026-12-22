# DSH 方案 C 阶段 E：隔离样例授权边界

关联 [#349](https://github.com/xuchen-cloud/project_mind/issues/349)，属于 [#326](https://github.com/xuchen-cloud/project_mind/issues/326)，依赖阶段 D 的真实官方模块客户端。需求为 [方案 C](../requirements/dsh-host-c.md)。

交付范围：`packages/dsh-ui/modules/admission.mjs` 给 D 的隔离客户端提供官方 `loadBundle(url)` / `resolveAsset(reference)` 运输钩子。宿主批准包名、精确版本、引用、SHA-256、字节数及 MIME；加载端再次核验内容。脚本上限 8 MiB，CSS 1 MiB，图片与字体各 4 MiB。资源无需通用 fetch，未批准引用、版本、类型、摘要、大小及重定向全部拒绝。官方相对 `plugins/??...&rev=...` 引用和根相对资源均必须精确匹配清单；路径穿越、外部 URL 不得加入审批。非脚本先校验再生成本地 Blob URL，以满足官方同步资产解析契约；生命周期结束释放 URL，无持久缓存。

页面只接收样例实际使用的 `{page:'table-results'}`，交由可信 `navigate` 回调，附加宿主确定的作用域，不接受 URL、原生命令或路由参数。样例插入动作和异步结果回调通过 `guard` 绑定 Workspace、Project、Session、generation；每次执行、资源 I/O 与摘要计算返回后重新检查当前作用域。变更任一范围即撤销此实例；显式撤权阻断后续动作并释放资产。没有获批 RPC，`rpc` 全部拒绝。资源故障保留错误，可重新创建授权恢复。

非目标：不发布生产插件入口，不在有权限的 Tauri 主窗口执行第三方 JS，不给任意包开放网络和原生权限，不声称 JSDOM 是恶意代码安全沙箱，不完成 F 的跨平台发行验收。批准构造器、私有资源读取、脚本执行和导航回调仅供可信载体持有，不能交给插件。异步动作的结果回调也必须使用 guard，单独包裹请求函数不足以限制后续 UI 更新。

验收条件：D 官方入口真实加载上述钩子；两个项目和会话切换、旧代次、撤权后的回调不可生效；拒绝损坏和越权资源与 RPC；失败后可恢复。D 集中运行联合样例生命周期验证，E 不重复全量集成。

## 验证

- 首次 TDD 执行 `node --test packages/dsh-ui/modules/admission.test.mjs` 因模块不存在失败，然后实现通过。最终 8 项通过，覆盖实际 combo 引用格式、精确版本、摘要、MIME、大小预算、重定向、路径与 URL、未知资源、各作用域失效、显式撤权、延迟资源读取、审批快照及失败清理恢复。运行 Node v26.8.1，未启动应用。
- 修改前检查运行进程，仅见 `tauri dev --no-watch`，未发现开启文件自动重启的 Tauri 进程。
- D 真实官方入口联合结果待其集中验证；本记录的单测结果不等同于生产插件开放或最终 Issue 验收。
