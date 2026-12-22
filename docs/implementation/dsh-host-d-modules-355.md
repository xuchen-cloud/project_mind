# DSH Host D：可信模块隔离实验

关联 [#355](https://github.com/xuchen-cloud/project_mind/issues/355)，属于 [#326](https://github.com/xuchen-cloud/project_mind/issues/326)。依赖 C 的真实 Host 协议，联合 [E 的资源授权实验](dsh-host-e-admission-349.md)。这是独立客户端实验，不是主窗口插件开放或完整产品验收。

## 工作包

交付：复用官方模块服务、Cordis Loader、React 和 renderer，真实安装一个含工具、排序表格、输入动作、默认行数配置的可信包；验证安装、热配置、禁用、启用、重连、Host 重启和卸载。非目标是更改生产 RPC、用户 profile、Office、Mind 外壳或主窗口脚本权限。测试只创建临时目录、合成会话和本地模型服务。

验收范围是独立最小根页面。样例卡片挂在宿主声明的 `mind.table` Slot，查询由真实 `session/prompt` 执行 `mind_table`，返回的 canonical tool result 经真实模型协议进入卡片；输入按钮写入当前 Session 的实验草稿；页面按钮经授权模块交给宿主固定意图。没有把独立页面说成现有 conversation 的消息内卡片，也没有把实验草稿说成生产聊天编辑器。

## 官方接入

`packages/dsh-ui/modules/client.mjs` 只包装官方能力：

1. 使用 Host HTML 注入的 `__ModuleLoader__.create({boot, staticModules, loadBundle, resolveAsset})`，不自行解释第三方格式。
2. 先 prefetch immediately 行，保证 React 的提供模块先注册，再预取其余批准行，保留载入失败的具体错误。
3. 安装同版本 Cordis Loader，将 `loader.internal` 指向该模块系统，使用 `modules.entries.start` 激活，核对每个真实 entry 的 ACTIVE 状态，再调用官方 renderer.mount。
4. 后续使用 `modules.entries.sync`，再次检查状态；退出依次 unmount、释放 Cordis fiber、dispose 模块系统。

样例的 `package.json` 使用官方 `dsh.bundle.patch`、`dsh.client` 和 `./client` export。`client.js` 是官方 `window.__ModuleLoader__.load({id,factory})` 注册产物。Host 用官方 `tools.register` 注册工具，用 Config 的 volatile schema 发布默认行数；设置通过官方 `settings/update` 保存，客户端通过官方同步配置引用订阅。没有 Mind 专用插件清单或安装器。

Host 官方资源引用为 `plugins/??<package>/client.js&rev=<revision>`；包内 chunk 为 `plugins/<package>/client.<name>.js?rev=<revision>`。测试仅投影批准的原始 Host 行，保留版本和引用，用各行的官方单资源 URL 组成启动批次。React 与 renderer 来自同一图。Cordis 平台 seed 与 Loader 从 assistant 的同版本官方包读取，不使用静态客户端的旧 Cordis。

## 隔离与授权边界

JSDOM 独立 Window 使用 outside-only 执行，未暴露 process、Tauri、fetch、XHR、WebSocket、Worker 或 EventSource。私有资源读取在测试控制器内，只请求当前 Host，拒绝重定向，读取累计限制 8 MiB。可信测试先采样固定 Host 产物形成批准摘要，再次读取时由 E 按精确包版本、MIME、字节数和摘要校验，才允许执行。该采样是测试审批来源，不能替代生产安装来源认证。

这不是 OS 安全沙箱：Node 后端包仍运行在共享 Host 进程；JSDOM 和注入的官方平台 seed 也不是针对恶意 JavaScript 的隔离保证。仅允许仓库内已审查可信样例，禁止据此开放任意第三方 JS。生产载体仍须在无原生能力的独立 WebView/受约束进程落实平台 seed、资源通道和授权。

按钮只拿 scoped actions，不拿批准清单、资源 reader、原始 RPC 或导航 URL。回调绑定 workspace/project/session/generation；配置跨 await 后再次核对原授权并写入捕获的客户端实例。禁用前撤销动作，随后官方 graph sync 移除 Slot、脚本记录与样式，重新启用申请新授权。根页面及缺省 Session scope adapter 属于实验宿主，独立于可卸载样例生命周期。

## 验证记录

开发按失败驱动验证：缺少适配模块先红后绿；真实 Host 发现工具 output 必须带 render；官方立即模块和 Slot 注册协议差异由真实加载失败定位修正。缺少 actions 服务、批准后损坏脚本均明确失败，随后用原始产物重试成功。

完整定向命令：

```sh
PATH=/private/tmp/node-v24.24.0-darwin-arm64/bin:$PATH node --test packages/dsh-ui/modules/client.test.mjs packages/dsh-ui/modules/admission.test.mjs packages/dsh-ui/modules/lifecycle.integration.mjs
node scripts/check-ui-standards.mjs
git diff --check
```

Node 24.24.0 下，9 项 E 边界单测与 1 项 bootstrap 单测通过；新增停用后回调检查和默认行数二次执行后，仅重跑受影响 lifecycle，1 项真实集成通过（约 8.2 秒）。合计覆盖 11 项。`check:ui-standards` 与 `git diff --check` 通过。

联合测试覆盖：真实 pnpm 安装和 Host backend applied、动态官方 client 激活、真实工具结果和排序、草稿按钮、受控页面意图、配置从 3 热更新为 5、过期项目回调拒绝、独立客户端重连、禁用前撤权、Slot/样式/模块记录清理、重新启用、Host 进程重启恢复配置和会话、真实 pnpm remove 卸载。负例包含缺少服务、摘要损坏、未授权 RPC；E 单测另外覆盖 MIME、大小、恶意路径、延迟读取和权限撤回。

未启动应用窗口，不对主窗口或用户数据运行测试。不运行全应用构建：本包只有独立 `.mjs` 实验和可信样例产物，没有生产 import/原生接口或前端构建入口变更。样例读过设计规范和公共组件入口；独立官方 React 图没有导入主应用公共 React 组件，样式只引用现有语义变量，表格最多 10 行且不创建有界滚动区。未做目视、输入法、窄屏及打包应用验收。

## 与 #352 的兼容性

比较 `eb5f6e6..3d9bdd2` 的变更路径：#352 将旧静态客户端依赖从根迁入 dsh-ui workspace，修改 adapters、类型与构建别名；没有修改 `packages/dsh-assistant/package.json`、其 lock、runtime、launch fixture 或官方 rc.4 依赖。此包新增 `modules/` 文件，不导入 adapters 或其反向宿主引用，不修改根/package 锁图。JSDOM 仍是根 devDependency；平台 seed 锚定 assistant/package.json；样例声明兼容 schemastery peer。测试可复用相同官方依赖树，整合时仅需确认这些路径和锁图仍未变化。

## 下一阶段

生产接入还需把官方 conversation 的工具消息 Slot、真实输入编辑器、设置和导航接入同一客户端图，并将当前实验 scope/actions 改为原生可信归属提供者；双项目/工作区配置与数据隔离、关闭 Tab 后重开和完整资源错误恢复仍需产品级验证。打包应用无重编译安装、Windows 和不可信后端进程隔离不在本实验的已通过范围。
