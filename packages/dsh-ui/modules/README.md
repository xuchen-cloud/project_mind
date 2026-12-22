# DSH 动态插件面板

[工作包 #362](https://github.com/xuchen-cloud/project_mind/issues/362) 将 [#355 的加载实验](../../../docs/implementation/dsh-host-d-modules-355.md) 和 [#349 的资源校验](../../../docs/implementation/dsh-host-e-admission-349.md) 接入方案 C 的静态客户端。继续使用 DSH rc.4 的安装器、Host 模块图、客户端加载器和 Slot。Mind 壳、原生导航、主题和现有聊天组件不接管插件代码。

## 使用

1. 在 DSH 插件管理中安装并启用可信包。**安装可能执行 Node 代码。** 界面授权只能约束浏览器侧。不要在共享 Host 安装不可信后端。
2. 会话输入栏出现「插件面板」后，选择包并核对版本、摘要和允许的动作。没有外部客户端模块时不增加入口。插件详情中可以查看当前范围的界面授权。
3. 点击「授权并打开」。确认按工作区 profile、项目或工作区会话范围、包名和版本内容摘要保存在本机。相同版本换了脚本也需要重新同意。关闭面板销毁运行实例，重开同一版本可复用授权。「撤销界面授权」立即移除面板实例。要停止后端，请在 DSH 插件管理中禁用或卸载。
4. 面板插入的文本留在当前输入框，用户检查后自行发送。Esc 可关闭。切换会话不会把旧面板或草稿带入新会话。

## 兼容范围

|界面|可用行为|
|---|---|
|静态编入的 DSH 组件|原来的聊天、轨迹、模型、文件、设置、工具卡片和插件管理继续走静态客户端。|
|官方 `plugins.bundle.config`|以包名为 key 注册，收到 `view: "page"`。适用于可独立展示的页面，不要求引用 Mind 服务。见[浏览器用例](panels.browser.mjs)中运行时生成的第二个包。|
|`mind.panel`|根级列表槽。可选的 `ctx.mindPanelActions.insert(text)` 仅向绑定会话插入 1 至 4096 个字符的非空白草稿。|
|`mind.table`|只给[可信测试样例](sample-table/package.json)提供专用动作。可展示本会话已加载的最近一次 mind_table 结果、排序、打开固定结果视图和设置 1 至 10 行。没有历史结果时需先插入请求并手动发送。样例不会随应用自动安装。|

外部包须由 DSH 识别为启用的 web 客户端，并提供官方 `./client` 注册脚本。当前加载单文件客户端以及官方 modules、ui-react、ui-renderer、ui-slots 依赖和 React 分块。内置包和 Mind 保留包不在外部目录重复激活。任意远程调用、透传配置文档、插件自带分块或独立资源、对主布局和会话服务的直接访问、替换现有工具卡片均未开放。缺少依赖、未注册兼容槽、校验失败或启动超时在当前面板报错。其他会话可以继续使用。

## 升级检查

- [Node 通道](../../dsh-assistant/scripts/ui-modules.mjs)只在交互式嵌入 Host 注册。原生载体仅允许 catalog 空请求和 load 的 id、digest 请求。目录和脚本从当前官方模块图读取。脚本按包名、版本、内容生成授权摘要，每个资源另验 SHA-256、类型和 8 MiB 上限。
- [控制器](host.mjs)监听插件变化、连接重置和访问权限。异步完成时校验 profile、项目、会话上下文、授权及加载代次。只把经过筛选的启动图和脚本传给子页面。原生通道、Host 凭据、其他插件和会话消息不传入。
- [隔离页](frame-entry.mjs)使用仅允许脚本的 sandbox iframe。静态 Cordis 引导需要动态求值，收到插件字节前追加更严格的 CSP。父子只通过专用 MessageChannel 交换允许的动作。插件异常、关闭、禁用、撤权或切换会话会释放通道和页面。这个机制不能隔离 Node 端代码，也不提供独立进程的资源隔离。
- 每次升版核对官方图字段、引导脚本、React 分块、Slot 和插件变更事件。用来源清单检查原始哈希。保留静态 UI 的 12 个差异及理由见[方案 C](../../../docs/requirements/dsh-host-c.md)。

从仓库根使用 Node 24 和已安装的 Playwright 浏览器。浏览器脚本默认复用仓库的 Playwright，亦可用 PLAYWRIGHT_MODULE 指定本地入口。它使用临时 profile、真实 Host、本地模型服务和生产构建的客户端，以 HTTP 和 WebSocket 测试载体代替 Tauri。原生权限和桌面分发分别验证。

```sh
node --test packages/dsh-assistant/test/ui-modules.integration.mjs packages/dsh-ui/modules/*.test.mjs packages/dsh-ui/modules/lifecycle.integration.mjs
node packages/dsh-ui/modules/panels.browser.mjs
PLAYWRIGHT_BROWSER=webkit node packages/dsh-ui/modules/panels.browser.mjs
npm --prefix packages/dsh-ui run test:integrity
npm --prefix packages/dsh-ui run check:adapters
```
