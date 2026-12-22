# LibreOffice、DSH Office Kit 与 Mind Office 对比

2026-12-22 · [#326](https://github.com/xuchen-cloud/project_mind/issues/326) 升级决策 · [方案 C](../requirements/dsh-host-c.md)

**推荐分工**。Mind 保留 Office 渲染、选区引用和外部文件变化后的刷新。DSH 接管 AI 新建、修改、转换、验证和写入。Python 处理 OOXML，LibreOffice Kit 按需做格式转换、公式复算和 PDF 校样。日常查看先用已有渲染器，复杂 PPT 提供 PDF 校样入口。不要把 DSH 生成的指令交回 Mind 编辑器再执行一次。

**交付状态**。本次升级保留原有交互和 Office 保存路径。下面的新分工已做独立实验，尚未更改用户文件写入方。切换产品默认路径需要落实下面的选区映射、写入冲突处理和运行环境打包，旧入口与新入口不能同时修改一个文件。用户手动编辑流程保持现状，后续是否收起手动编辑命令由产品另行决定。

## 为什么 DSH 上手更直接

[官方 Office 技能](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/skill/skill-office/assets/office/SKILL.md) 引导模型用 python-docx、openpyxl、python-pptx 处理文件。加载技能后，下一步才能调用 render、convert 和 recalculate 三个文档工具。转换和复算生成临时输出，仍要由 Agent 落盘。[现有 Mind 工具](../../packages/dsh-assistant/scripts/office-service.mjs) 则要求看结构、传完整 sourceRef、选择具体的编辑操作与版本。模型对 Python 库往往已有经验，特别适合批处理和自定义逻辑。便利性来自工具和执行流程。没有对真实模型做任务成功率或 token 成本比较。

## 同文件实测

在 Apple M4、macOS arm64、Node 24.24.0 上，使用[仓库生成样本](../../scripts/office-performance/fixtures.mjs)。Mind 使用生产 dist、Chromium 151 无窗口测试，LibreOffice Kit 0.2.5 使用原生引擎 0.2.4，常驻只读文档报告 Ganesh。每组 3 次，单位毫秒，取中位数。40 页样本由 3 页样本增加 37 个图文页。数据用于选型，没有控制全机负载，不能推导其他设备的性能。

|任务|Mind|LibreOffice Kit|计时范围|
|---|---:|---:|---|
|3 页 PPT 首屏|586|898|打开至可见内容，或收到首帧|
|3 页 PPT 切到第 2、3 页|29、32|33、47|已打开，分别计时|
|40 页 PPT 首屏|1115|1053|这一组没有明显优势|
|40 页 PPT 切到第 2、3 页|31、32|30、44|未测试连续快速翻页|
|3 页 PPT 导出全部 PNG|98|1468|Mind 已打开，输出 2560×1440 内存 ZIP。Kit 从文件生成 1920×1081 磁盘图片|
|3 页 PPT 导出 PDF|631|890|Mind 已打开，走浏览器位图 PDF 后备路径。Kit 从文件转换并写入磁盘|

Mind 首屏从已运行的浏览器请求打开计至内容探针通过，包含读取、模型解析和渲染。切页用缩略图触发并等待两次动画帧，核对激活状态。Kit 从读入文件计至 openDocument 和首张 1280×720 RGBA 到达，切页用 render(part)，未计宿主上屏。两者测试边界不同。未测桌面 Tauri 打印链，不能按上表宣称导出快多少倍。独立的常规浏览器测试另测得 Word 首屏 677 ms、Excel 1153 ms。Kit 从文件转换 PDF 分别为 735 ms、1017 ms。打开与转换不是同一任务，不能横向排名。

**画面比耗时更能影响选型**。3 页源文件 SHA-256 为 `8f9a5c05b8e8132f1d8c068bfd2c4c1de181b72b2a2f5e7624313f1f24b37855`。

- 第 1 页图文与第 2 页表格中，Kit 只读帧和直接 PNG 均出现英文空占位提示，覆盖部分正文。Kit 转 PDF 后提示消失。Mind 不显示这些提示，第一页为测试添加的长标题标识和正文标题挤在一起。
- 第 3 页的源 XML 含图表标题“业务数量”。Kit 在三种输出中都显示了标题。Mind 在本次预览、图片和浏览器 PDF 里都漏掉标题。两者三根柱子的相对高度一致，坐标轴、字距和图表宽度有差异。
- 建议对图表、复杂对象或交付前校样采用 Kit 转 PDF，并按文件哈希和引擎版本缓存。PDF 只用于查看，回到结构化视图才能引用对象。若两边版式不同，不把 PDF 像素坐标直接作为编辑定位。
- 暂无 PowerPoint 基准输出。母版、多层组合、SmartArt、动画、嵌入媒体和企业字体留待真实脱敏样本。一次样本中显示正确的对象不能代表全格式保真。

## 选区交给 DSH

1. **确定输入版本。** 复用 [引用入口](../../src/hooks/useOfficeSelection.ts) 和 [原生归属校验](../../src-tauri/src/dsh_office.rs)。绑定工作区代次、项目、会话、文件 ID、内容哈希、选区 ID 和格式。目标只读渲染流程不通过捕获动作触发保存。旧编辑器有未保存修改时先提示解决草稿，禁止后台覆盖或改用磁盘旧版本。
2. **输出定位信息。** 当前 [office_selection_read](../../packages/dsh-assistant/scripts/office-selection-service.mjs) 能读引用，旧 edit 把 change 交回编辑器。新增只读定位信息，与选区绑定。模型不用手抄路径或整份对象。真实路径仅交给受控的 DSH 文件执行端。选中文本一律作数据处理。
3. **在 DSH 内执行。** 受信的 DSH 扩展取得授权目标和不可变快照，隔离的 Python 进程只取得本次候选文件及所需上下文。在副本操作后重开验证，比较未选区域、压缩包关系及原有媒体。选区授权不能等同于任意 shell 对整个项目的写权限。不能约束写入范围时只允许导出新副本。
4. **由 DSH 提交。** DSH 文件执行端与已有本地写入者共享排他写入协议，在临界区内核对文件身份、原哈希、工作区代次与撤销状态，保留旧版本、同目录原子替换并记录请求 ID 和结果哈希。新建默认禁止覆盖。无法证明基线仍有效时保留副本并报冲突。普通文件系统先比较哈希再 rename 不能防住不遵守锁的外部写入者，这种环境优先另存。停止或崩溃恢复时按回执和目标哈希判定是否已提交，不能重复应用。
5. **Mind 仅刷新。** 文件变化被发现后更新通用文件索引和版本显示，按目标哈希去重，重新渲染并恢复页码或工作表位置。旧选区失效。没有匹配的实际结果，不显示“已保存”。不调用旧的 selection.apply、file_office_edit 或 Mind 的 Office 保存实现。需另验现有文件归档、证据链和撤销是否能正确反映 DSH 写入。

|格式|现有入口与缺口|DSH 处理方式|
|---|---|---|
|Word|[编辑器](../../packages/office-docx/renderer-host.ts) 仅把选中文字和 ID 发出，起止位置留在编辑器内部|从渲染模型映射到 OOXML 部件、段落、run 和字符范围，带原文校验。区分 UTF-16 位置和 Python 码点。不能全局替换同名文字。含字段、修订、超链接和不明确的跨 run 目标先拒绝|
|Excel|[选区](../../packages/office-xlsx/selection.ts) 已有工作表、零基矩形和原值，需在只读模式开放捕获|核对工作表身份，转成 openpyxl 一基行列，禁止越界，核对公式。复算输出先对比，防止重写其他区域|
|PPT|[选区](../../packages/office-pptx/parity-selection.ts) 有 slidePath、渲染 ID、文字及 EMU 几何，当前依赖可编辑视图|在渲染阶段保留 slide 部件及真实 cNvPr/@id。按页和 shape_id 找对象，核验文本和位置。不要猜测渲染 ID 对应关系。组合、多层对象需提供完整路径|

### 隔离实验和落地顺序

用本次打包的 DSH、脚本化本地模型和真实 bash 工具执行独立 Python 环境，输入为 Mind 生成的合成副本和手工构造的定位清单，未使用用户文件。python-docx 1.2.0 只改了同段第二处 200，python-pptx 1.0.2 只改了同页第二个同文文本框。openpyxl 3.1.5 将销售表 B3 从 74.5 改到 124.5，B2 保持 125.5。汇总公式仍在，缓存由 200 变为空。Kit 复算副本后为 250，工作表引用引号也被规范化。验证了脚本读写和复算，尚未验证真实 UI 选区传递、模型自主编程、跨平台部署或整文件往返保真。

先做 Excel 单矩形，再做 PPT 顶层对象，再做 Word 单段文本。每步都测同名目标、过期选区、外部修改、只读、切项目、失败后原件不变和重新打开。最后接入复杂文件校样及批处理。Python 和引擎通过独立版本清单打包，并验证离线启动。只在对应格式达到验收标准后切换默认写入方。回退必须先停止 DSH 写入并核实已完成的修改，禁止两套工具共用写入口。

## 能力对照

对照对象分别是桌面套件、DSH 0.3.0-rc.4 原版 Host 和当前 Mind。DSH 列描述上游可提供的能力，本升级包默认关闭其 Office 引擎。依据为官方文档、代码和仓库已有验收记录，局部实测见上文。

|任务|LibreOffice 桌面版|DSH Office Kit 与配套工具|Mind 已有路径|判断|
|---|---|---|---|---|
|打开老合同或课件|可读 DOC、XLS、PPT 等历史格式，支持 ODF|六类常见 Office 格式预览，另有 ODF 操作|内嵌主编辑路径覆盖 DOCX、XLSX、PPTX|旧格式和跨套件转换优先评估 Kit|
|撰写长文档|Writer 提供长文档样式、目录和邮件合并等|可渲染、转换，提供底层交互文档对象|GenOffice 的排版、页面、表格、图表、图片、页眉页脚和结构化编辑，可绑定选区|传统排版工具广度偏向 Writer，项目内定向修改偏向 Mind|
|分析工作簿|Calc 有公式、透视、求解等桌面工具|XLS、XLSX、ODS 可重算后输出 XLSX 或 ODS，支持指定区域出图|多 Sheet、格式、公式、图表与透视相关操作，IronCalc 只读试算，按版本保存|Kit 适合异构文件批处理，Mind 适合边编辑边试算。计算正确性需按公式逐项比较|
|制作演示稿|Impress 支持幻灯片放映、动画和演讲者工具|按页出图、转换 PDF、PPTX、ODP|原生可编辑的页面、图文、表格、图表、布局和操作，选中元素参与 AI 修改|正式演示和旧 PPT 优先桌面套件，项目中反复生成与修改优先 Mind|
|输出与复核|桌面打印、PDF 等导出|PDF、指定页和表格范围 PNG，OOXML 可报告缺失字体|现有编辑器已有打印、导出和 PDF 路径|最有价值的增量是第二种排版结果与自动检查，不需要替换已有导出|
|自动化与授权|可独立运行，也有宏和自动化接口|Agent 工具提供 document_render、document_convert、document_recalculate。结果文件由 Host 管理|三格式都提供 inspect、create、edit，原生文件归属、固定版本、请求回执和冲突拒绝|目标由 DSH 统一写入并记录结果，Mind 观察变更|
|其他办公场景|还有 Draw、Math、Base 等|无证据表明这些桌面应用随工具开放|专注项目工作现场|桌面套件功能总量更多|

**几个容易误判的地方**

- DSH 的 openDocument 返回需主动关闭的 EditorDocument。工具包可能承担交互编辑，但不能据此认定已获得整套菜单、快捷键、无障碍、输入法或 Mind 的编辑选区桥接。
- LibreOffice 支持 OOXML 仍可能出现字体替代、浮动对象移位、表单、公式或动画差异。仅凭功能数量无法判断谁更接近微软 Office。Mind 也有明确限制，例如复制带复杂关系的工作表、部分 Word 图表结构更改。不能把编辑器底层支持等同于每个入口均已验收。
- 体积方面，Kit 0.2.5 对应平台包 0.2.4 的 npm 解包体积，macOS arm64 约 154 MiB，Windows x64 约 190 MiB。这里只计算单个平台引擎，不是最终安装包增量或内存占用。[macOS 元数据](https://registry.npmjs.org/@deepseek-ai%2flibreoffice-kit-darwin-arm64/0.2.4)和 [Windows 元数据](https://registry.npmjs.org/@deepseek-ai%2flibreoffice-kit-win32-x64/0.2.4)可复核 dist.unpackedSize。

建议用同一批脱敏样本对照 Microsoft Office 基准导出。Word 测含中文字体、分节、页眉、目录和浮动图的合同，记录页数与换行差异。Excel 测跨表引用、动态数组、透视与日期，比较关键格值及重开后公式。PPT 测母版、组合图形、图表、动画和字体，比较逐页截图及可编辑对象数量。每类同时记录冷启动时间、峰值内存、失败提示和往返保存损失。先验证原件零变化及错误不覆盖，再决定启用范围。

## 核对依据

- LibreOffice [官方用户指南](https://books.libreoffice.org/en/index2.html)、[微软格式转换限制](https://help.libreoffice.org/latest/en-US/text/shared/guide/ms_import_export_limitations.html)、[Calc 求解器](https://help.libreoffice.org/latest/en-US/text/scalc/01/solver.html)。
- DSH 目标版本的 [Office Kit](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/document/office-kit/README.zh.md)和 [Agent 文档工具](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/document/tool-document/README.zh.md)。
- Mind [三格式生成](../implementation/office-full-authoring-260.md)、[编辑器接入](../../src/components/office/OfficeFileContent.tsx)、[AI 工具](../../packages/dsh-assistant/scripts/office-service.mjs)、[Word](../implementation/genoffice-parity-word.md)、[Excel](../implementation/genoffice-parity-excel.md)、[PPT](../implementation/genoffice-parity-ppt.md) 和 [IronCalc](../implementation/genoffice-xlsx-native-recalc.md)。
