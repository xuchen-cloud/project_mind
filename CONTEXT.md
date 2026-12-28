# Project Mind

Project Mind 帮助个人在长期工作空间中组织阶段性项目，使当前理解、历史依据和下一步行动保持在同一上下文内。

范围更新（2026-10-09）：用户确认将项目内 HTML/Markdown/Word/Excel/PPT 编辑预览及开源软件集成独立为[需求 #118](docs/requirements/project-file-integration.md)；原 HTML Issue #115 迁出 AI [需求 #97](https://github.com/xuchen-cloud/project_mind/issues/97)。AI 仍负责 File 成果生成、HTML/Markdown 原始源码续改及原生保存/版本/撤销，#118 不作为 AI M0～M4 发布前置。

## Language

### 工作边界

**Workspace**：
长期存在的工作与知识边界，承载跨项目或不属于任何阶段性项目的持续积累。
_Avoid_：Project、Area、临时项目

**Project**：
围绕一个明确结果建立的阶段性工作现场，有开始、推进和结束；没有完成终点的长期责任或知识领域不属于 Project。
_Avoid_：Workspace、Area、长期领域

**Archive**：
让 Project 可逆地退出活跃工作范围的状态变化，不表示该项目已经完成，也不删除项目及其内容。
_Avoid_：Complete、Delete、项目结束

**Project Label**：
直接附着在 Project 上的多值自定义分类，用于表达项目类型、优先级等非生命周期属性。
_Avoid_：Project Tag、Project Status、Archive

**Project Status**：
Project 在生命周期中任一时刻唯一的自定义状态，例如“计划中”“进行中”或“已完成”；它独立于 Project Label 和 Archive。
_Avoid_：Project Label、Project Tag、Archive

### 信息沉淀

**QuickNote**：
特定作用域中唯一的可变信息缓冲区，用于立即记下尚未决定最终形式或沉淀位置的内容。
_Avoid_：Daily Note、Record、正式归档

**Workspace QuickNote**：
Workspace 中唯一的低摩擦捕捉缓冲区，可以暂存想法、简要规划和候选行动；内容只有在用户决定长期保留或持续跟踪后，才转化为 Record 或 Todo。
_Avoid_：状态看板、Daily Note、Todo List

**Project QuickNote**：
Project 中唯一的低摩擦捕捉缓冲区，用于暂存已经明确属于该项目、但尚未决定是否沉淀为 Project Record 或 Project Todo 的内容。
_Avoid_：项目状态摘要、Project Record、Project Todo

**Record**：
已经判断值得保留、可以独立查找和引用的信息单元；它具有相对完整的上下文，可以继续修订，但不再是待处理的临时片段。
_Avoid_：Note、Activity、Conclusion（对象）、QuickNote

Record 正文以统一 canonical 文档为准，手工编辑与独立助手写入复用同一原生保存服务、不可变版本、块标识与版本 CAS。助手修改前协调目标编辑器 flush Committed Content；未接受的 AI 预览或忙碌编辑器会阻止提交，后续正文或元信息变更不能被旧操作覆盖。

**Project Record**：
归属于一个 Project 的 Record，用于保存该项目中的事件、材料、观察或判断，其生命周期与所属 Project 一致。
_Avoid_：Workspace Record、跨项目记录

**Workspace Record**：
不归属于某个阶段性 Project、没有预定结束时间的长期 Record，用于沉淀方法、框架、跨项目经验或持续关注的领域内容。
_Avoid_：Project Record、Area

**Voice Record**：
通过同时采集麦克风与系统声音形成的 Record，保存原始音频、按时间对齐的转写，以及由转写派生的实时字幕和会议纪要；它仍然归属于 Workspace 或一个 Project。
_Avoid_：录音文件、独立会议对象、普通 Record 附件

**Recording Session**：
一次 Voice Record 从开始到明确结束的持续采集过程；暂停和继续不会创建新的 Recording Session，明确结束后不能再次继续。
_Avoid_：音频分段、字幕批次、独立 Record

**Voice Source Track**：
Recording Session 中保持同步且来源可区分的原始声音，包括麦克风声音与当前输出设备播放的全部系统声音；两者共同构成 Voice Record 的原始音频依据。
_Avoid_：混合音频、独立 Voice Record、Transcript

**Speech Recognition Profile**：
Workspace 中将 Voice Record 的混合音频转化为 Transcript 的可选识别方案，可以由云端实时服务或本地语音模型提供。
_Avoid_：AI Profile、翻译模型、润色模型

**Utterance Segment**：
由连续语音活动界定、具有原始时间轴位置的短语音单元，是分段式语音识别与下游文字处理的稳定输入。
_Avoid_：音频文件分片、Transcript 段落、静音片段

**Live Captions**：
Recording Session 进行期间随语音更新的多行文字视图，可以在原文与已配置的目标翻译之间切换，但不改变被保存的原始转写。
_Avoid_：Transcript、会议纪要、正文

**Transcript**：
与 Voice Record 时间轴对应且不可编辑的原始语音识别文本，是润色、翻译和会议纪要的事实来源；用户修改其内容时，应先复制到 Record 正文。
_Avoid_：Live Captions、润色正文、会议纪要

**Meeting Minutes Snapshot**：
从 Voice Record 当前 Transcript 累计生成的最新只读会议纪要；后续生成会替换该快照，复制到正文后的内容不再随快照变化。
_Avoid_：Transcript、可编辑正文、历史纪要列表

**Context Lexicon**：
从同一作用域近期 Record 中提炼的专有词和不常见词集合，为语音识别、润色、翻译和会议纪要提供上下文增强。
_Avoid_：Tag、完整 Record 拼接、全局词典

### 行动

**Todo**：
需要被跟踪直至完成的明确行动，按照归属分为 Workspace Todo 和 Project Todo。
_Avoid_：Task、Record、QuickNote

**Project Todo**：
归属于某个 Project、用于推进该项目结果的 Todo，其生命周期与所属 Project 一致。
_Avoid_：Workspace Todo、跨项目 Todo

**Workspace Todo**：
直接归属于 Workspace、不依赖任何 Project 的 Todo，用于个人事务、跨项目事项或不需要建立 Project 的行动。
_Avoid_：Project Todo、未归类 Project Todo

**Workspace View**：
以 Workspace 当前工作范围为尺度查看 Todo 的集合，包含 Workspace Todo，以及归属于未进入 Archive 的 Project 的 Project Todo；它可以在 Workspace 或任一 Project 中查看，不改变其中任何 Todo 的归属。
_Avoid_：Workspace Todo、仅 Workspace Todo、Todo 归属

**Current Project View**：
以当前 Project 为尺度查看 Todo 的集合，只包含归属于当前 Project 的 Project Todo，不包含 Workspace Todo 或其他 Project 的 Project Todo。
_Avoid_：Workspace View、Workspace Todo、跨 Project Todo

**Subtask**：
Todo 下可独立安排和完成的较小行动单元，可以有自己的完成状态、截止日期和顺序。
_Avoid_：Todo Progress、进展、子项

### 材料

**File**：
归属于 Workspace 或一个 Project、被所属工作现场持续管理的外部材料，可以被查找、引用、标记并随内容变化保留版本。Workspace 与 Project 共用文件身份、导入、编辑、版本和引用流程，归属相互隔离。
[文件管理范围](docs/requirements/file-lifecycle.md)涵盖 Word、Excel、PowerPoint、PDF、HTML、Markdown 和 TXT。网页样式、脚本、图片等关联资源可供当前文档读取，不单独建立 File 或 File Version。
_Avoid_：Document、附件记录

**Workspace File**：
直接归属于 Workspace、不依赖 Project 的 File。普通文件根为工作区的 `files/`，与内部元数据和项目目录隔离；它复用共享内容 Tab 与双栏，不汇总或复制 Project File。
_Avoid_：占位 Project、项目文件汇总、内部数据文件

**File Version**：
同一个 File 在特定时点的内容版本，依附于该 File，不是新的独立 File。版本可有自定义显示名称和重要标记；它们不改变版本号、内容或身份。重要版本不被自动清理。
_Avoid_：Document Version、独立 File

File 的当前内容可以持续保存，File Version 是不可变历史。应用内编辑和已识别的外部修改均在该文件最后一次修改满 3 小时后自动归档。保存、关闭和历史归档是不同动作。当前内容的 revision/hash 用于并发检查，不能用未归档字节替换已有 File Version。明确的 AI 当前内容读取可收束人工批次以取得固定依据，后台扫描不建立这一边界。

### 组织

**Tag**：
在单一作用域内对内容进行轻量分类和连接的标记，不形成层级，也不创造新的内容容器。
_Avoid_：Folder、Area、全局标签

**Workspace Tag**：
只用于 Workspace 范围对象的 Tag，不能附着到任何 Project 或 Project 范围对象。
_Avoid_：Project Tag、跨项目标签、全局标签

**Project Tag**：
只用于一个特定 Project 内 Record、Todo 和 File 的 Tag，不能跨 Project 或用于 Workspace 范围对象。
_Avoid_：Workspace Tag、跨项目标签、全局标签

**Internal Reference**：
对象之间可导航的上下文连接，不改变目标对象的归属或标签作用域。Workspace 范围对象可以引用 Project 对象；Project 范围对象只能引用同一个 Project 内的对象，不能引用 Workspace 或其他 Project。
_Avoid_：Tag、归属关系、跨 Project 引用

**Contact**：
Workspace 中可复用的人员信息，可以被 Workspace 和各 Project 范围的内容提及。
姓名、工号、邮箱、昵称和备注属于同一个 Contact；多个昵称使用分号分隔，备注允许多行。统一搜索跨字段匹配字面关键词。CLI 通过独立的通讯录读写权限访问，修改只更新明确给出的字段并核验版本，不改变 Project 内容授权或 Contact Mention 的含义。
_Avoid_：User、Assignee、Project Contact

**Contact Mention**：
内容中指向 Contact 的上下文连接，用于表达人员相关性，不表示负责人、执行者或权限关系。
_Avoid_：Assignee、任务分配、权限授予

Voice Record 的说话人可关联 Contact；用户确认声音后，其声纹在本 Workspace 本地保存供后续录音匹配。自动匹配结果保留明确标记，未经确认的匹配不会更新联系人声纹。详细边界见[本地说话人区分](docs/requirements/voice-speaker-diarization.md)。

### Context 与 Agent

Workspace 在 debug/release 中统一免密码打开；本地密钥随工作区元数据保存，不再提供密码锁定/解锁。旧凭据迁移和目录访问边界见 [ADR-0011](docs/adr/0011-open-workspaces-without-a-user-password.md)。

**Workspace Session（工作区会话）**：
归属于整个 Workspace 的助手会话，以工作区及其各 Project 的授权内容为工作范围，保留独立于 Project 会话的对话历史。
_Avoid_：占位 Project、全局跨工作区会话

**Scheduled Task（定时任务）**：
绑定一个工作区会话的持续执行安排，在指定时间把任务内容发入原会话并交由助手执行；它与用于跟踪行动完成情况的 Todo 相互独立。
_Avoid_：Todo 截止日期、提醒消息、独立会话

**Context（工作上下文）**：
由 File、Record、Todo、会话、知识、Overview 和记忆等组成的持续工作现场，既为 Agent 提供理解依据，也承接其工作成果，并通过页面供用户与 Agent 共同查看、编辑和维护。Context 中的内容保留各自的业务身份、归属和生命周期，单次模型输入仅选取其中与任务相关且已授权的部分。
_Avoid_：单次提示词、全量模型输入、只供 AI 读取的资料库

**Agent（助手）**：
在 Context 中理解用户目标、读取相关依据并采取行动的统一 AI 协作者，其成果与后续理解回到 Context 持续沉淀。编辑器、Project 和 Workspace 中的入口是不同工作场景，场景仍遵循明确的作用域、授权和内容生效规则。
_Avoid_：按入口划分的独立 AI 身份、全局共享上下文

**Agent Harness**：
Agent 的运行与协作环境，组织模型、会话、工具、Skill、MCP、Plugin 和 Memory Component，并通过 Context 完成工作。扩展与记忆行为采用 Workspace 统一配置，各 Project 沿用；运行开关、时间和频率由 Harness 的结构化设置管理。
_Avoid_：Agent 本身、模型本身、Context 内容库

**Skill**：
以文件表达、可供 Agent 复用的工作方法与行为说明，采用 Workspace 统一配置，各 Project 沿用。用户与获相应文件修改权限的 Agent 均可直接编辑；Agent 修改后告知实际结果。记忆与整理行为写在同一个 Skill 的两个章节中，运行调度单独由 Harness 设置管理。
_Avoid_：记忆条目、AI Editor Skill、运行调度设置

**Memory Component（记忆组件）**：
Harness 中组织记忆读取、使用和维护的组件，通过 Context 能力并遵循 Skill 中的记忆与整理行为完成工作。记忆内容属于 Context，组件负责 Agent 如何使用和维护这些内容。
_Avoid_：记忆正文、另一份记忆存储

**Memory（记忆）**：
Agent 沉淀并供后续工作使用的理解，包括 Overview 和 Workspace 长期记忆；两种形式保留各自的作用域、来源和生命周期。
_Avoid_：仅 Workspace 长期记忆、原始资料全集

**Memory Behavior（记忆行为）**：
Agent 针对新交互和任务中的信息，判断应记住什么、保存到哪里，并定向新增或更新当前理解的工作方式；也包括用户明确指定某项内容的纠正、替换或停用。它可更新 Overview 和 Workspace 长期记忆，按信息的适用范围与授权选择目标，由 Workspace 统一 Skill 的记忆行为章节表达。
_Avoid_：记忆条目、仅长期记忆写入、硬编码的语义分类规则

**Organization Behavior（整理行为）**：
Agent 回看已有资料和记忆，补全理解、合并重复、处理冲突、清理过时内容并调整结构的工作方式。它可更新 Overview 和 Workspace 长期记忆，与记忆行为按发生场合区分，而不按写入对象区分；由同一 Workspace Skill 的整理行为章节表达，实际调度时间、频率和开关由 Harness 的结构化设置管理。
_Avoid_：仅 Overview 更新、长期记忆之外的独立系统

**AI 网络连接**：当前 Workspace 的模型调用共用系统代理、自定义 HTTP/HTTPS 或直连设置；连接测试使用同一设置。范围及限制在[独立需求 NP1 / #119](docs/requirements/ai-network-proxy.md)维护。

### AI 编辑（现有实现术语）

下列术语描述当前编辑器能力，保留其内容生效规则；统一 Agent 的能力组织以 Context、Agent Harness 与 Skill 为准。

**AI Editor Skill**：
归属于 Workspace、可在 QuickNote 和 Record 编辑器中复用的用户自定义编辑能力，由名称、说明和提示词表达意图，并可分别适用于文字和图片菜单。
_Avoid_：AI Artifact、Ask、固定结果模式

**Image Interpretation**：
AI Editor Skill 对编辑器中一张图片的内容进行理解并生成文字结果，图片本身始终保持不变。
_Avoid_：图片编辑、图片修改、像素编辑

**AI Modification**：
AI 针对选中内容提出的替换建议，只有在用户明确接受后才成为正文。
_Avoid_：自动改写、已保存内容

**AI Answer**：
AI 根据选中内容生成的补充回答，只有在用户明确插入后才成为正文。
_Avoid_：Ask、AI Artifact、已保存内容

**Editor Skill Job**：
AI Editor Skill 针对一个显式文字选区或一张图片运行的一次临时会话，承载待确认的 AI Modification 与 AI Answer。
_Avoid_：图片 Job、持久化 AI 历史、编辑器全局会话

**Committed Content**：
编辑器中已经由用户确认、允许保存的正文视图，不包含任何仍待确认的 AI Modification 或 AI Answer。
_Avoid_：实时预览内容、编辑器 DOM 快照

**AI Metadata Fill**：
用户在 Record 标题区域显式发起的 AI 标题与 Tag 填写操作，依据 Committed Content 和同作用域现有 Tag，优先复用现有 Tag，必要时新增少量 Tag；成功时标题与 Tag 一起生效。整篇 QuickNote 发布成新 Record 时自动触发同一能力；QuickNote 自动保存和追加到已有 Record 不触发。
_Avoid_：AI Editor Skill、AI Answer、自动后台分类、跨作用域 Tag 推荐

### 内容携带

**Record Export**：
单条 Workspace Record 或 Project Record 在其 Committed Content 状态下形成的本地可携带副本，可表现为 Markdown/ZIP、DOCX 或 PDF，但不改变原 Record。
_Avoid_：Backup、Workspace Export、未确认内容快照

### AI 工作上下文

**Overview（AI Overview）**：
Context 中由 Agent 与用户共同查看、纠正和维护、有版本与来源依据的作用域理解，供后续工作按问题渐进读取；独立于用户 QuickNote，不是普通 Record。Project Overview 承载项目理解及“项目背景与约定”，Workspace Overview 承载工作区层面的理解。
_Avoid_：Project QuickNote、项目主页、用户已确认事实

**Workspace 长期记忆**：
唯一归属于 Workspace、可由该工作区内有权 Project Agent 沿用的精简、当前有效且有来源依据的跨任务信息。来源出自 Project 不改变归属；项目专属稳定背景与约定保存在 Project Overview 的“项目背景与约定”栏目。用户在项目会话中明确要求记住通用信息时，内置 Agent 按具体请求保存到 Workspace 并告知位置；指代或适用范围不清时先澄清。沿用记忆不授予原文读取或记忆写入权限，来源状态、授权及用户纠正或停用继续约束操作与使用。
_Avoid_：Project Memory、项目背景栏目、原始 Record、会话全文

**Scope Grant**：
Agent 或外部连接在指定 Workspace 内、针对明确 Project 或 Workspace 范围获得的操作授权；只有实际获授的目标和操作可执行，资料正文、模型声明或工具参数不能扩大它。
_Avoid_：当前页面、模型声明的授权

**Context Instruction**：
用户明确保存的作用域上下文说明，与模型生成知识、QuickNote 分离；模型不能自行修改。
_Avoid_：磁盘 AGENTS 自动发现、模型推断、QuickNote

**Operation Receipt**：
Workspace 中保存的原生操作实际成功结果，绑定调用方、请求和真实目标，供结果追溯、安全重试及授权范围内的撤销与恢复使用。
_Avoid_：模型自述完成、临时通知

## AI 规格与实现依据

统一 AI 产品语义以[主规格](docs/requirements/ai-work-context-spec.md)为准，长期记忆边界与生命周期见[长期记忆需求](docs/requirements/workspace-memory-lifecycle.md)。实现约束与交付状态分别见[工程契约](docs/requirements/ai-work-context-engineering-spec.md)和[验收台账](docs/requirements/ai-work-context-acceptance.md)。原领域文档中的实现长段落与历史验证记录已原文移至[AI 领域证据历史](docs/technical/ai-domain-evidence-history-20261010.md)，其中历史结论不代表统一模型已交付。
