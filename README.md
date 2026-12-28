# ProjectMind

ProjectMind 是一个 `workspace-first`、本地优先的桌面工作台，当前技术栈为 `Tauri 2 + React 19 + TypeScript + SQLite`。它围绕 Workspace、Project、QuickNote、Record、Voice Record、Todo 与受管文件组织信息，并提供可配置的编辑器 AI 技能。

## 当前产品基线

- 通过 `Workspace Gate` 打开或创建工作区，并把数据库、配置、AI 缓存、日志与临时文件统一保存在工作区根目录下的 `.project-mind/`
- 提供始终可访问、不可关闭的 Workspace 图标页签，作为工作区级入口
- 在工作区页维护一份固定单例的 `Workspace QuickNote`
- 在工作区页维护工作区级Record列表，并支持新建、编辑、删除记录
- 在工作区页维护跨项目 Todo 视图，支持创建、状态切换、优先级、进展、引用、联系人提及与标签
- 在 Workspace 和 Project 首页将封面、标题、QuickNote 与 Record 编排为统一页面，滚动后标题吸顶
- 在项目Record中支持富文本正文、标题、`#标签` 自动同步、内部引用 `[[...]]`、联系人提及 `@...`
- 在项目侧边栏浏览记录与文件，支持搜索、标签筛选、文件导入、重命名、标星、版本切换、删除与拖拽导入
- 提供顶栏全局搜索、项目页签、归档项目入口、设置入口与工作区菜单
- 提供可配置、可绑定模型的编辑器 AI 技能
- 设置 → Skills 支持导入 `.zip` / `.skill` 压缩包：选择当前范围，点击“导入 Skill”。包内应有一个带 YAML `name`、`description` 的 `SKILL.md`（位于根目录或单层 Skill 文件夹），可附带 `scripts/`、`references/`、`assets/`。导入使用同一原生发现器校验并刷新列表，不覆盖同名 Skill；可继续启用、禁用或删除。压缩包上限 10 MB，展开后 50 MB / 1000 项。
- 在 Project 内用独立内容页签打开 Record、File 和 DSH 会话，支持双栏、排序、移栏和布局恢复
- 在应用内预览文本、代码、Markdown、图片和 PDF；项目 HTML 在独立 Wry 原生子 WebView 中运行，允许脚本与联网；读取和引用绑定实际 File 身份及版本
- Project 助手复用 DSH 原 Chat、Trajectory、输入框和插件设置，沿用工作区模型配置，可在输入区选择已配置模型
- 提供项目标签、联系人、AI 设置、富文本样式、页面宽度等设置能力
- 支持 Voice Record 双轨录音、录音恢复、纯录音、本地或云端识别、实时字幕、转写回放、搜索和会议纪要

## 当前主路由

- `/workspace`：工作区
- `/workspace/records/:noteId`：Workspace Record 焦点页
- `/projects/:projectId`：项目首页
- `/projects/:projectId/records/:noteId`：Project Record 焦点页
- `/projects/:projectId?content=<tabId>`：Project File 或会话内容页签
- `/settings/:section`：设置路由桥接

## 运行方式

需要本地可用的 `Node.js`、`Rust` 和 Tauri 桌面依赖。开发与测试建议使用桌面内置版本 Node.js 24.24.0。DSH 0.3.0-rc.4 要求 `^24.22.3 || >=26.13.1`。

```bash
npm install
npm run dev:tauri
```

开发时需要避免源码变化自动重开窗口，可使用 `npm run dev:tauri:manual`。两个开发入口均先静默编译内置 `mind`，使会话使用与源码一致的 CLI，无需安装到系统 PATH。Tauri 的 `beforeDevCommand` 统一先运行 `npm run prepare:dev-runtime`，成功后再启动 Vite；准备失败会阻止启动。所有构建的新建和打开工作区均无需密码；AI 凭据使用随工作区保存的本地密钥。旧工作区优先复用已有本地密钥，无法解密的旧 API Key 需重新填写，详见[免密码工作区决策](docs/adr/0011-open-workspaces-without-a-user-password.md)。

`prepare:dev-runtime` 复用桌面资源准备脚本的 `--development` 模式，支持本机 macOS arm64/x64、Windows x64 和 Linux x64：校验并准备 manifest 固定的 Node（不使用系统 Node 替代），构建 Record / Source worker，生成 Source 所需的共享 Node 与资源收据，并沿用 `build:office` 生成 Office 开发资源。首次会下载固定 Node 归档并按各 Office 包 lock 安装依赖；可用 `PROJECT_MIND_NODE_ARCHIVE` 指定已有归档，仍须通过原 checksum 校验。开发准备不安装或 stage DSH production，也不 stage Office 发行副本。

开发模式按本机选 target；若设置 `TAURI_ENV_TARGET_TRIPLE` 或 `CARGO_BUILD_TARGET`，必须与本机一致。发行命令 `prepare:desktop-runtime` 仍必须通过参数或这两个环境变量显式提供一致的 Rust target，不会默认使用本机。

仅启动前端：

```bash
npm run dev
```

构建：

```bash
npm run build
```

构建会按各包 lock 安装 Word、PPT、Excel、Markdown 的局部依赖，并校验固定上游源码。仅启动前端开发服务器前，可先运行 `npm run prepare:dev-runtime` 准备上述资源；`npm run dev` 本身只启动 Vite。Windows 构建使用 Windows 的 Node 与 XLSX sidecar，PDF/打印接入 WebView2；macOS 使用 WKWebView。

前端单元测试：

```bash
npm run test:unit
```

UI 约束检查：

```bash
npm run check:ui-standards
```

生产分包边界检查（先执行构建）：

```bash
npm run build
npm run check:bundle-boundaries
```

后端检查：

```bash
cargo check --manifest-path src-tauri/Cargo.toml
```

## Workspace 结构

```text
<workspace-root>/
  .project-mind/
    workspace.json
    workspace.sqlite3
    cache/ai/
    logs/
    tmp/
  <Project A>/
    .project-mind/embedded-note-assets/
  <Project B>/
```

说明：

- `workspace.sqlite3` 是当前业务主库
- 项目实体对应工作区根目录下的真实项目文件夹
- 项目导入文件默认落到对应项目目录
- 记录中托管的图片资源落在 `<project-root>/.project-mind/embedded-note-assets/`

## 生成演示 Workspace

```bash
npm run seed:demo
```

默认会在 `~/Documents/ProjectMind Demo Workspace` 下生成仅包含当前领域对象的演示数据，也可以指定路径：

```bash
cargo run --manifest-path src-tauri/Cargo.toml --example seed_demo_data -- --workspace-root "/path/to/demo-workspace" --force
```

## 目录结构

- `src/`：React 前端、页面、编辑器、状态管理、Tauri API 封装
- `src-tauri/`：Tauri 宿主、SQLite 数据层、工作区运行时、文件与 AI 命令
- `docs/product-prd.md`：当前产品基线
- `docs/system-design.md`：当前系统架构与模块边界
- `docs/alpha-ux.md`：当前信息架构与主用户流
- `docs/design-system.md`：当前设计与交互约束
- `docs/remaining-work.md`：当前唯一的仓库内未完成事项总表
- `docs/README.md`：文档索引与归档规则
- `.impeccable.md`：设计上下文与产品气质

## 当前限制

- 当前数据库 schema 版本及迁移以 [`src-tauri/src/db.rs`](src-tauri/src/db.rs) 为单一来源，包含原生 AI、Record/文件版本、会话索引、Overview 和记忆服务；旧领域数据通过兼容迁移复制为当前 Record。
- DSH 会话通过应用附带的 Mind CLI 接入当前作用域的原生 Record/Todo/File 读取与保存；固定 File 来源与自动版本管理仍沿用原生服务。知识/记忆的完整统一工作流仍未交付；原生保存和外部 CLI/MCP 继续保留。
- 项目 HTML 按[现行规格](docs/requirements/html-webview-preview.md)执行原始 JS/CSS，允许联网、HTTP(S) 导航和网络表单，遵循引擎 CORS 与权限规则；不开放 Tauri 命令或本机特权协议。本站点资源读取绑定 Workspace、根 File 身份与固定版本/hash，限制在同 Project 的站点根内；固定历史缺少依赖快照时明确失败，不混读最新资源。下载管理暂不支持。
- HTML 的[实现与验证记录](docs/implementation/html-webview-preview-20261023.md)覆盖 macOS 原生组件；Windows 部分 HTML/Office 编辑、保存重开已有证据，但完整项目壳的分栏/跨窗口拖移、安装包、多屏/DPI、安全及 Office 完整功能矩阵仍有缺口，按[未完成事项](docs/remaining-work.md)继续验收。HTML 源码编辑与历史依赖快照也未完整交付；旧静态 iframe 验证仅代表历史阶段。
- macOS 是当前主要开发和验证平台；Windows 的 Voice Record 与页面驻留仍缺完整实机验收。
- 当前未完成事项统一记录在 [`docs/remaining-work.md`](docs/remaining-work.md)。
