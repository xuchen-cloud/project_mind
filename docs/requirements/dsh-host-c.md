# Mind 托管 DSH 的方案 C 与升级计划

[工作包 #326](https://github.com/xuchen-cloud/project_mind/issues/326) 基于 develop 32f858f，复用 [共享运行时 #250](dsh-shared-runtime-delivery.md) 和 [组件融合](dsh-ui-component-integration.md)。目标版本为官方 [0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4) 预发布版。先保留现有产品契约完成升级，动态插件另设准入和验收。下文描述目标与实施顺序，不代表验收结果。

## 升级基线与剩余耦合

|位置|当前实现|升级时重点核对|
|---|---|---|
|[Node 启动](../../packages/dsh-assistant/scripts/runtime.mjs)|0.3.0-rc.4 官方 base、web-app 和独立浏览器资源，旧 web-app 副本及安装后脚本补丁已删除|profile 层顺序、standard / ptc 内组件、认证入口、临时 overlay、模型和凭据隔离|
|[会话](../../packages/dsh-assistant/scripts/project-workspace.mjs)|通过 SessionQuery 只读观察，标题修复与内容变更分别计数。保留 Mind 对作用域与文件归属的校验|控制器方法、持久化格式、目录键、归档和跨项目事件|
|[模型](../../packages/dsh-assistant/scripts/shared-model.mjs)与[来源](../../packages/dsh-assistant/scripts/source-bridge.mjs)|迁移模型目录和选择接口，用公开工具执行后事件投递文件来源|正文块、子工具父标识、策略替换及不可用模型|
|[客户端](../../packages/dsh-ui/adapters/client.jsx)与[原生通道](../../src-tauri/src/dsh_assistant.rs)|静态 React 源码和浏览器依赖已对齐 0.3.0-rc.4。由 dsh-ui 工作区管理，直接读取 models/catalog|43 个静态源码入口不会因安装 npm 包自动增加。插件页能列出清单不表示已激活新控件|
|[分发](../../scripts/stage-dsh-runtime.mjs)|Node 24.24.0，Desktop UI 原有定制和 Office Kit Remote 客户端单独记录来源|生产依赖、许可证、平台二进制、用户 profile 和内置模板分离|

**Office 的演进单独实施。** 本次升级保持原有 Office 接口，保留手工编辑体验。目标是 Mind 只负责显示、选区引用和刷新，DSH 通过 Python 完成文件操作，LibreOffice 按需复算、转换及校样。切换顺序、实测数据和前置条件见 [Office 方案](../technical/office-libreoffice-dsh-20261222.md)。

## 静态 UI 对齐与升级验收

[工作包 #360](https://github.com/xuchen-cloud/project_mind/issues/360) 依赖 #350、#354 和 #355。保留 Mind 外壳和组件入口，不修改主导航、双栏布局、主题控制和 Office 写入流程。Node、浏览器 Remote 和嵌入组件使用同一发布版。根工作区与运行时共用 Office Kit 的官方 Remote 描述，删除另一份旧版副本。

|接入位置|当前实现与验证|
|---|---|
|会话与输入|打开视图声明 `facets.conversation`，隐藏时释放视图引用。真实会话同时检查用户气泡和流式回复。按编辑器坐标追加文件，覆盖两个连续引用、双栏、草稿、后台任务及会话回收。|
|文件消息|使用 `uiConversation.userText` 注册规则，通过 `conversation.user.text.node` 渲染。固定文件携带原路径与版本，普通文件复用主程序导航。撤掉对 `slots.register` 的拦截。选区展示摘要，消息正文不改写。|
|设置与插件|官方通用设置工厂、插件管理页与已编入的插件卡片读取真实授权。跨端用例从清单点击进入 agent-loop 详情，并验证插件配置槽渲染。|
|样式与浮层|内嵌面板复用官方图标资源，最后一个面板卸载时释放。两个面板的弹窗、菜单和文档浮层保持各自归属。主应用的 React DOM 不变。|
|原生通道|只增加 `remoteAccess/follow`、`sessionStatus/follow`、`sessionStatus/mark` 和 `toolResults/watch`。原生端附加真实上下文并核验会话。Node 按当前归属筛选已读快照和变更，归属改变后重新判断。|

**升级维护范围。** [来源清单](../../packages/dsh-ui/provenance.json) 记录 43 个静态浏览器入口及逐文件原始哈希。rc.4 对齐时上游差异从 18 个文件降到 14 个。[工作包 #362](https://github.com/xuchen-cloud/project_mind/issues/362) 又恢复了两个文件，目前剩 12 个。目录外另有一个仅调整相对路径的 PDF 测试。动态面板没有引入新的上游修改。

|本次恢复|Mind 侧保留的行为|
|---|---|
|ui-conversation 的 apply.ts|在会话插件的 Cordis 作用域内提供视图偏好，保持轨迹标签可见。设置页和其他消费者继续使用原始开发者偏好。|
|PDF 的 locales.ts|用官方语言文件，越界页码提示留在预览适配器。|

|仍有差异的文件|保留理由|
|---|---|
|上传 1 个，runtime.ts|按项目注入上传通道。直接切回上游会使用窗口级上传钩子。|
|聊天与输入 4 个，ChatGroupSeat.tsx、ComposerContentEditable.tsx、view-binding.ts、InputBar.tsx|保留过程折叠与实时进展、隐藏面板不抢焦点、模型缺失时仍可编辑及模型选择入口。|
|输入菜单 2 个，MenuView.tsx 和同名样式|保留候选分组、滚动与键盘选择。|
|浮层 1 个，MenuSurface.tsx|按当前面板内锚点顺序放置浮层，避免双栏时跨出宿主。|
|预览 4 个，ImageBody.tsx、MarkdownBody.tsx、PDF 的 assets.ts 和 pdf.tsx|使用本地资源与 PDF worker，沿用文件打开、链接处理和选区交互。|

**带 UI 的插件。** 静态页面沿用官方 Slot。运行时安装的兼容包现在可从会话输入栏的「插件面板」打开。面板由 [Mind 适配器](../../packages/dsh-ui/modules/panels.jsx) 注册，复用 DSH 对话框并隔离加载。详见[接入、授权和验证说明](../../packages/dsh-ui/modules/README.md)。此范围包括独立的包配置页面和面板，依赖完整 DSH 主布局、未开放服务或自定义 Remote 的插件仍需适配。

**下次升级顺序。** 核对官方标签、提交、归档哈希和每个入口，再更新工作区依赖与锁文件。将本地差异逐项对照新接口，优先删除可由官方服务取代的修改。源码别名只接管浏览器入口，生成的 Remote 仍从 npm 解析。remote-access 仅取源码，避免包自引用把 Remote 指向没有分发的 lib。按[组件命令](../../packages/dsh-ui/README.md)验证完整清单、构建和真实会话，再检查原生授权、双栏交互及[旧数据演练](../implementation/dsh-upgrade-rehearsal-348.md)。

**与 #338 的主题约定。** 新版外壳负责将用户的浅色、深色或跟随系统选项解析为 `html[data-theme="light"]` 或 `html[data-theme="dark"]`。浅色时清除旧的 body 深色标记。经典窗口沿用 `body[data-ds-dark-theme]`。聊天、设置、预览及各自浮层通过同一处[面板适配](../../packages/dsh-ui/adapters/surface.jsx)同步颜色。切换时保持组件和会话挂载。

## 静态客户端边界

[工作包 #350](https://github.com/xuchen-cloud/project_mind/issues/350) 记录静态 React 客户端与主程序拆分时的基线。当时版本尚未随 Node 升级。以下指标分别统计编译依赖、源码差异和通信边界，不能把移动依赖视作减少安装体积。

|位置|升级前|本包完成后|
|---|---|---|
|主程序直接声明的 DeepSeek 包|37 项|0 项。版本由 [dsh-ui 工作区](../../packages/dsh-ui/package.json) 维护，继续使用根锁文件与同一 React 实例|
|DSH 客户端引用 Mind 的 src|文件图标和来源类型两处|0 处。宿主传入 FileIcon，来源对象复用[公共协议](../../packages/agent-contracts/source.d.ts)。聊天、设置与浮层共享原有查询缓存|
|浏览器源码入口|手列 73 项|从[来源清单](../../packages/dsh-ui/provenance.json) 的 39 个包生成。迁移时逐项比对 73 个匹配与目标，无差异。保持 /remote 的原有包解析|
|上游目录内有本地差异的文件，含新增|27 个|26 个。恢复插件清单页上游原文。仅在静态清单页的单独作用域内提供空的加载状态，有真实模块服务时直接使用它|

后续升级先在包内调整依赖和来源清单。从仓库根运行 npm ci，再执行包内 test:integrity、check:source、check:adapters 及下方真实会话验证。边界测试拒绝宿主直接引用上游或客户端私有文件、客户端反向导入 src 和浏览器引入原生转换引擎。主应用仅使用导出的聊天、设置、图标和预览入口。原生权限、进程、工作区归属、会话数据与业务操作保持原来职责。

当时的源码差异包括流与上传、会话视图及输入行为、Portal 与样式、文档预览。移除时逐组验证同一窗口内的双栏焦点、草稿、取消、回跳和浮层归属。插件清单只表示宿主已发现相应包，动态 UI 加载和授权按 D、E 单独验收。

### 浮层归属

[工作包 #354](https://github.com/xuchen-cloud/project_mind/issues/354) 将上游差异文件从 26 个减到 18 个。六个浮层组件和公共导出文件恢复为官方原文，原来新增的 HostPortal 文件移出上游目录。菜单背景保留一行差异，将背景移到实际父节点末尾，保证 CSS 锚点排在背景前。上游支持按挂载容器维护锚点顺序后可移除这一行。

[Vite 绑定](../../packages/dsh-ui/vite-aliases.mjs) 只在编译内嵌静态 UI 基础组件时，将其 react-dom 导入定向到[局部浮层适配器](../../packages/dsh-ui/adapters/host-portal.tsx)。这些文件目前只使用 createPortal。升级时检查该导入集合、组件包目录和实际构建。显式指定的其他容器保持原目标，默认 body 目标在 React 树内寻找最近的宿主。主应用、其他包与独立网页的 React DOM 保持不变。没有使用全局替换或修改编译产物。动态安装的插件须通过独立的模块与授权验收。

已在 macOS arm64 验证静态客户端来源与适配构建、主构建、真实 Harness 会话、嵌套与切换面板及卸载回收。无头 Chromium 在开发服务与生产构建的双面板样例中均验证了浮层归属、菜单背景顺序、Esc 关闭顶层弹窗和主应用浮层独立性。该样例不覆盖桌面 WebView 的平台差异。

## 决策及职责

Mind 持有整个应用窗口。每个打开的 Workspace 共享一个 Node Harness 和一个插件 profile。每个可见的 Project 或 Workspace 消费独立作用域的客户端连接，聊天与设置复用该作用域已有客户端。运行中的任务随 Session 归属，隐藏面板或切换焦点只解除视图订阅。原生层持有工作区打开代次、真实目录、Session 归属和授权。保留只读历史模式，不因模型未配置或第三方插件故障而要求用户删除旧会话。

|负责人|唯一负责的行为|双方约定|
|---|---|---|
|并行 Mind UI 工作|导航、左右栏、标题、Tab、尺寸、焦点、滚动、设置入口、主题和动效|继续由 src/components 和设计 tokens 决定布局。DSH 不接管顶层路由、快捷键和 body 样式|
|DSH 客户端适配|聊天、轨迹、工具、输入、插件及运行设置内容|保持 [宿主接口](../../packages/dsh-ui/adapters/index.d.ts)。组件只占父容器，Portal 归属 .dsh-ui-host，隐藏面板不抢焦点|
|Mind 原生和 Node 适配|授权、模型、持久化、文件、CLI、Office、任务|界面只能申请操作。工作区代次、项目、Session 从连接与存储重新确认，权限沿用 [ADR 0009](../adr/0009-bind-agent-operations-to-workspace-and-atomic-receipts.md)|
|官方 DSH|执行、插件组合与依赖、工具、模块解析、Slot 生命周期|按一个发布版本锁定，适配层不自行解释第三方 JS 格式|

### 对接并行的 Mind 外壳设计

当前原型把已打开项目放在左栏，项目内的内容 Tab 放在顶部。该布局属于外壳的设计选项，不写入 DSH 协议。切换左栏项目时按 Workspace、Project 和 Session 恢复各自的草稿、滚动位置和焦点。切换左侧文件目录或会话列表只改变浏览区域，明确打开一个对象才改变正文。文件阅读页插入引用时，由宿主确定目标栏和会话，沿用 `insertDshFileReference`。设置从原入口打开，返回时恢复先前焦点。调整字号或分栏宽度只重排内容，避免重建客户端和重连流。

两边通过 [入口类型](../../packages/dsh-ui/adapters/index.d.ts) 和宿主容器交接。外壳侧用双栏、窄屏、字号切换和长内容样例验收布局。DSH 侧用两个真实项目、持续生成的会话和未发出的引用草稿验收状态。外壳改版合并前双方共同核对项目切换、关闭 Tab 后重新打开、设置返回、Esc 和输入法组合键，不以原型中的模拟数据作为运行时测试结果。

## 交付顺序

所有阶段关联 #326。A 至 C 为升级工作，D 至 F 是方案 C 后续插件落地工作，独立验收后才对用户开放。各阶段复用前阶段仍有效的验证。

|阶段及依赖|交付和非目标|验收与验证范围|
|---|---|---|
|A，依赖 #250、#323|冻结宿主接口、采集基线、核对版本及 Node 要求，不调整外壳|对照类型、原生权限、已存在的组件和集成测试，记录版本差异|
|B，依赖 A|迁移内置 Node、官方依赖、启动组合及业务适配，不引入第二套用户数据|锁文件可重建，Node 单测和真实进程集成覆盖模型、作用域、旧历史、CLI、任务和 Office，打包清单与许可证一致|
|C，依赖 B 的协议|迁移客户端交互与原生通信，保留现有控件和入口，不放宽 RPC 权限|真实发送、停止、重开、文件引用、设置、模型切换和隔离，前端构建、Rust 定向测试。双栏和窄屏随外壳改版联合验收|
|D，依赖 C|在隔离测试环境以官方模块系统加载可信样例，不向用户开放任意 JS|无重编译安装含工具、卡片、输入动作、配置的一个真实包，启停、重连、重启、卸载和样式清理|
|E，依赖 D|绑定授权与扩展页面，交由 Mind 导航，不恢复独立 DSH 整体布局|两个项目切换、过期回调拒绝、未授权 RPC 和恶意资源拒绝，权限撤回，错误可恢复|
|F，依赖 E|开放通过验证的插件范围，建立升级和回退演练，不自动更新内核|macOS、Windows 干净安装机上验证包管理器、离线重启、旧版本数据回退、升级中断及插件冲突|

## 让上游升级可重复

1. **运行时来源**。[版本锚点](../../packages/dsh-assistant/upstream.json) 指定官方 release，运行时直接依赖固定到同一版本，锁文件固定传递依赖和完整性。独立核对 [Node 清单](../../packages/agent-host/runtime-manifest.json)。npm 各子包的 latest 指针可能不同，升级以官方整套发布为准。本次恢复官方 web-app，仅保留 Office Kit 的 Remote 客户端，排除本地引擎，保留预览、选区和 Mind 的 Office 服务。详见 [Office 对比](../technical/office-libreoffice-dsh-20261222.md)。
2. **按顺序选择接入方式**。先用官方 profile、overlay、Context 服务和 Slot，其次把能力做成 Mind 插件。必须适配内部接口时只在一个模块捕获和恢复原方法，记录对应测试及删除条件。禁止用替换编译后 JS 字符串的方法长期修复 Windows 路径。路径在真实目录和授权边界统一，分别测试盘符、UNC、扩展路径、跨目录及历史归属。
3. **客户端独立消减**。现有静态客户端作为可回滚基线。先验证实际 wire DTO，再迁移启动图。给旧源码的每组修改指定去向，避免整目录盲目覆盖。连接和上传归 transport，文件展示、候选、模型选择归 Slot，焦点/滚动/Portal 归视图适配。文件预览和图标独立于聊天，保留 PDF 资源清单和 HTML 隔离。删除某项补丁前先用现有回归用例证明替代路径等价。
4. **边界检查**。每次升级比对有效的 Host 行、浏览器依赖、注入服务、Remote、Slot 和资源名。新增 RPC 默认拒绝。锁文件、启动、安装包和真实请求均通过后更新兼容记录，独立记录当前静态 UI 和动态客户端的结果。移除旧实现前至少覆盖一次从旧数据恢复。

## 客户端模块与 UI 插件

参考官方 [Web 启动内核](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/web/README.zh.md)、[模块服务](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/modules/README.zh.md) 和 [插件管理](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-plugin-manager/src/client/index.ts)。

**启动和接入。** D 阶段在独立、无直接 Tauri 能力的客户端环境运行官方启动图。先让测试客户端加载 Host 输出的 manifest 和平台共享模块，再由 Cordis 激活一个 Mind 根布局与官方 conversation、settings 和 plugins 入口。目标是用 Mind 根插件替换官方完整布局，保留同一客户端图内的 React、renderer、locale、sessions 和 remoteAccess 单例。不要在已有静态 React 树再运行一次完整 Web App。若原型无法保留输入法、拖放、双栏或键盘焦点，继续保留现有入口，记录阻塞项。没有独立隔离能力前，第三方 JS 不进入有权限的主窗口。

**传输。** 保留受控 unary 和流式 RPC。实现官方 loadBundle 和 resolveAsset 时，使用独立资源通道，仅接收已批准清单的包、版本、文件标识和内容摘要。按连接代次解析到当前 Host，拒绝路径穿越、任意 URL、重定向和过期版本。脚本、图片、字体与 CSS 分别限制 MIME、大小和缓存生存期。不要放开现有通用 fetch 访问整个本机服务。自定义 RPC 按插件、具体方法、参数和会话范围逐项审核，收到的包名不能充当调用者身份证明。

**信任边界。** 能运行 Node 代码的插件可接触同进程数据。可信来源也要展示包、版本、权限、作用 Workspace、安装脚本及更新差异。未经信任的后端禁止装入共享 Harness。将来支持此类插件需要独立进程、操作系统权限约束和限定能力的代理。DSH 的同源 iframe 和 CSS 作用域只用于兼容性。官方安装入口及工具入口均须纳入策略，不能只隐藏按钮。

|插件能力|挂载或转发|不满足时的行为|
|---|---|---|
|无 UI 工具|通过受信的 Host profile 启用，沿用工具结果|缺少凭据、工具或安装器时准确列出原因|
|工具卡片、输入动作、交互表单|由同一 DSH 客户端图内的对应 Slot 渲染，回调绑定 Session|明确显示客户端加载失败，保留原始工具结果，阻断必须确认的操作|
|插件配置|保留 Mind 设置入口，使用官方插件页提供的配置 Slot|分别显示后端启用和客户端激活，缺失服务时提供诊断|
|独立页面、辅助面板|插件提出打开意图，Mind 判断是否映射到 Tab 或右栏|未支持的布局和原生能力明确标为不可用，不能静默跳转|
|终端、任意文件、凭据、外部应用|须产品逐项定义和授权|默认拒绝，不能继承主窗口权限|

**生命周期。** 安装前核对 profile 位置、可用包管理器、版本和权限。确认后下载，校验，再启用后端。客户端按 Host 的变更通知重算清单，读取 modules.entries 状态；界面只有在必须的 Slot 已注册、资源已加载、RPC 授权就绪后显示可用。安装成功、后端启用、UI 就绪、需要重启是不同状态。失败时记录插件和缺失服务，允许禁用或重试该项。停用前阻止新操作，待执行中操作结束或明确取消后销毁订阅、Slot、Portal、资源和视图。切换 Workspace 撤销旧代次，旧事件和延迟返回不可写入新范围。

## 保留交互及验收样例

- 聊天页、项目内容 Tab、双栏各自保留草稿和焦点。流式输出、停止后续发、轨迹折叠、历史分页、置顶、归档、分叉、删除和重启恢复均验证。切换页面不取消其他 Session 的任务。
- 保留统一模型菜单、每会话选择和运行中切换。已有请求继续，新请求使用新选择。失效时保留可编辑草稿和管理模型入口，无可用模型仍能读历史。客户端不得接收模型密钥。
- 选中文件、输入 @、从文件插入引用、打开消息引用、Office 固定选区、来源回跳、任务和 CLI 均绑定真实归属。两个 Project 同名文件与延迟响应必须测试。滚动边缘、遮罩、菜单可读性、中文输入法、键盘导航、缩放、窄屏和 reduced-motion 与 UI 会话联合验收。
- 正向插件样例提供一个返回表格的工具、消息内可排序卡片、插入查询的输入按钮和默认行数设置。用打包后的应用安装到 A，换同工作区 Project 验证配置共享与数据隔离，重启恢复，切到 B 验证隔离，然后停用、卸载。全程不重建 Mind。负向样例逐项移除服务、损坏资源、请求未授权方法、升级不兼容版本，确认聊天仍可用且明确报告失败。
- 发布前在临时副本上演练升级。先停止写入，备份 profile、注册表、会话、附件、插件锁和关联数据库并记录版本。新版本在副本验证，再切换整套 runtime 与 profile。出现不可读历史或权限回归则在恢复写入前退回原程序和成套备份。若升级后已有新写入，保留两份数据，先导出和核对增量，禁止旧程序覆盖新数据。


## 本次验证记录

在 develop 0029eac 上整合 #326 的升级。以下为 macOS arm64 本地结果，使用 Node 24.24.0。受影响用例修复后按仓库约定定向重跑，数量为合并覆盖。

- npm ci 干净安装、check:dsh 和 build:dsh 通过。test:dsh 单测 287 项通过，2 个 PowerShell 用例在本机跳过。test:dsh:integration 共 75 项通过，包含修正 SessionStore、查询和引用接口后重跑的两个用例。针对真实文件监听，改为逐批等待物理写入通知，继续要求五个消费者零额外扫描。
- 155 项前端定向测试、check:adapters、check:ui-standards 和 npm run build 通过。独立运行 [跨端测试](../../packages/dsh-ui/harness.integration.jsx)，使用真实 Node 服务和本地模型验证客户端、插件管理、模型清单、流式回复、设置与插件视图。该用例用网络直连代替 Tauri 载体。
- 原生 dsh_assistant 测试 63 项通过，3 项按原条件忽略。另测桌面资源、进程管理和生产 staging。macOS arm64 生产清单含 557 个包、35185 个文件，不含 LibreOffice。另用旧版创建有标题和对话的临时项目，切换新生产资源，核对会话 ID、标题和消息，再发送、重启、核对两轮记录。未写入用户数据。
- 由主 agent 核查实现边界与需求覆盖。未进行 Windows 真机验收、真实第三方动态 UI 安装、整机安装包签名或外壳改版目视验收。Office 的独立对照实验未将 Python 或 LibreOffice 纳入生产发行包。
