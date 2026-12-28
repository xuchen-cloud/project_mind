import { Button as ShadcnButton } from "../../ui/shadcn/button";
import {
  Clock,
  Contact,
  Cable,
  Pencil,
  RefreshCw,
  Settings2,
  StretchHorizontal,
  BookOpen,
  Mic,
  FolderSync,
  Puzzle,
} from "lucide-react";
import { Suspense, lazy, useEffect, useState, type ComponentType } from "react";
import { useNavigate, useParams } from "react-router-dom";

import type { SettingsSection } from "../../state/ui-store";
import { useUiStore } from "../../state/ui-store";
import { Dialog, SearchField } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "../home/home.css";
import "./settings-layout.css";
import { cn } from "../../ui/lib/cn";
import { SettingsDraftBoundary } from "./useSettingsDraft";
import { PageWidthSettingsPanel } from "./PageWidthSettingsPanel";

const ScheduledTasksPanel = lazy(() =>
  import("./ScheduledTasksPanel").then((module) => ({ default: module.ScheduledTasksPanel })),
);

const SkillsPanel = lazy(() => import("./SkillsPanel").then((module) => ({ default: module.SkillsPanel })));
const AiSettingsPanel = lazy(() =>
  import("./AiSettingsPanel").then((module) => ({ default: module.AiSettingsPanel })),
);
const AgentSettingsPanel = lazy(() =>
  import("./AgentSettingsPanel").then((module) => ({ default: module.AgentSettingsPanel })),
);
const DshSettingsPanel = lazy(() =>
  import("./DshSettingsPanel").then((module) => ({ default: module.DshSettingsPanel })),
);
const ContactSettingsPanel = lazy(() =>
  import("./ContactSettingsPanel").then((module) => ({ default: module.ContactSettingsPanel })),
);
const ExternalConnectionsPanel = lazy(() =>
  import("./ExternalConnectionsPanel").then((module) => ({ default: module.ExternalConnectionsPanel })),
);
const RichTextStylePanel = lazy(() =>
  import("./RichTextStylePanel").then((module) => ({ default: module.RichTextStylePanel })),
);
const UpdateSettingsPanel = lazy(() =>
  import("./UpdateSettingsPanel").then((module) => ({ default: module.UpdateSettingsPanel })),
);
const VoiceSettingsPanel = lazy(() =>
  import("../voice/VoiceSettingsPanel").then((module) => ({ default: module.VoiceSettingsPanel })),
);

interface SettingsDialogProps {
  open: boolean;
  activeSection: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  onClose: () => void;
}

const SETTINGS_GROUPS: {
  label: string;
  sections: {
    value: SettingsSection;
    label: string;
    icon: ComponentType<{ size?: number; className?: string }>;
    terms: string;
  }[];
}[] = [
  {
    label: "工作区",
    sections: [
      {
        value: "editor-appearance",
        label: "编辑器外观",
        icon: StretchHorizontal,
        terms: "界面布局 经典版 新版 侧栏 项目栏 页面宽度 富文本样式 字体 笔记 排版 正文 行距 标题 段落 模板 预设 布局 阅读 宽屏",
      },
      { value: "contacts", label: "联系人", icon: Contact, terms: "通讯录 成员 目录" },
      { value: "voice", label: "语音记录", icon: Mic, terms: "录音 转写 翻译 纪要 麦克风" },
    ],
  },
  {
    label: "模型与编辑",
    sections: [
      {
        value: "ai-models",
        label: "AI 模型配置",
        icon: Settings2,
        terms: "服务商 提供商 密钥 provider api key 连接 代理 网络 并发 默认用途 绑定 图片 对话",
      },
      { value: "ai-rewrite", label: "编辑器快捷操作", icon: Pencil, terms: "AI 技能 改写 润色 图片 右键" },
    ],
  },
  {
    label: "助手与任务",
    sections: [
      { value: "skills", label: "助手技能", icon: BookOpen, terms: "助手技能包 Skills 技能包 导入 安装" },
      { value: "dsh-assistant", label: "助手插件", icon: Puzzle, terms: "对话与插件 DSH 助手 DH助手 会话 聊天 偏好 终端 工具 扩展" },
      { value: "agent", label: "资料自动整理", icon: FolderSync, terms: "工作区自动化 工作区助手 命令行 维护 知识 执行模式 权限" },
      { value: "scheduled-tasks", label: "定时任务", icon: Clock, terms: "计划 自动化 调度" },
    ],
  },
  {
    label: "应用",
    sections: [
      { value: "external-connections", label: "外部应用授权", icon: Cable, terms: "外部连接 集成 授权 终端 命令行 MCP CLI" },
      { value: "updates", label: "应用更新", icon: RefreshCw, terms: "版本 升级" },
    ],
  },
];
const SETTINGS_SECTIONS = SETTINGS_GROUPS.flatMap((group) => group.sections);

export function SettingsDialog({ open, activeSection, onSectionChange, onClose }: SettingsDialogProps) {
  const [search, setSearch] = useState("");
  useEffect(() => {
    if (!open) setSearch("");
  }, [open]);
  const keywords = search.trim().toLowerCase().split(/\s+/);
  const groups = SETTINGS_GROUPS.map((group) => ({
    ...group,
    sections: group.sections.filter((section) =>
      keywords.every((word) =>
        [group.label, section.label, section.value, section.terms].join(" ").toLowerCase().includes(word),
      ),
    ),
  })).filter((group) => group.sections.length);

  const activePanel = (changeSection: (section: SettingsSection) => void) => {
    switch (activeSection) {
      case "scheduled-tasks":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <ScheduledTasksPanel open={open} onRunStarted={onClose} />
          </Suspense>
        );
      case "skills":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <SkillsPanel open={open} />
          </Suspense>
        );
      case "dsh-assistant":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <DshSettingsPanel open={open} />
          </Suspense>
        );
      case "agent":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <AgentSettingsPanel open={open} onModels={() => changeSection("ai-models")} />
          </Suspense>
        );
      case "editor-appearance":
        return (
          <div className="grid min-w-0 gap-5">
            <PageWidthSettingsPanel />
            <Suspense fallback={<SettingsPanelFallback />}>
              <RichTextStylePanel open={open} />
            </Suspense>
          </div>
        );
      case "updates":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <UpdateSettingsPanel />
          </Suspense>
        );
      case "contacts":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <ContactSettingsPanel open={open} />
          </Suspense>
        );
      case "voice":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <VoiceSettingsPanel open={open} />
          </Suspense>
        );
      case "ai-models":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <AiSettingsPanel open={open} section="models" />
          </Suspense>
        );
      case "ai-rewrite":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <AiSettingsPanel open={open} section="rewrite" />
          </Suspense>
        );
      case "external-connections":
        return (
          <Suspense fallback={<SettingsPanelFallback />}>
            <ExternalConnectionsPanel open={open} />
          </Suspense>
        );
    }
  };

  return <SettingsDraftBoundary>{(requestLeave) => {
    const changeSection = (section: SettingsSection) => {
      if (section !== activeSection) requestLeave(() => onSectionChange(section));
    };
    return <Dialog
      open={open}
      onClose={() => requestLeave(onClose)}
      title="设置"
      widthClassName="max-w-6xl"
      bodyClassName="settings-layout__body"
    >
      <div className="settings-layout">
        <aside className="settings-layout__sidebar">
          <SearchField
            type="search"
            aria-label="搜索设置"
            placeholder="搜索设置…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="settings-layout__search"
          />
          <HomeSidebarList label="设置分区列表" searchKey={search}>
            <nav
              className="settings-layout__nav"
              aria-label="设置分区"
              onKeyDown={(event) => {
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? buttons.length - 1
                      : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
                event.preventDefault();
                buttons[next]?.focus();
              }}
            >
              {groups.map((group) => (
                <div key={group.label} className="settings-layout__group">
                  <h3>{group.label}</h3>
                  {group.sections.map((section) => {
                    const Icon = section.icon;
                    const active = section.value === activeSection;

                    return (
                      <ShadcnButton
                        variant="ghost"
                        key={section.value}
                        type="button"
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "rounded-[var(--radius-8)] border px-3 py-2.5 text-left transition-[border-color,background-color,color] duration-[var(--duration-standard)] ease-[var(--ease-soft)]",
                          active
                            ? "border-[color-mix(in_srgb,var(--color-accent)_22%,var(--color-border))] bg-[color-mix(in_srgb,var(--color-accent)_10%,var(--color-bg))] text-text"
                            : "border-transparent bg-transparent text-text-muted hover:border-border hover:bg-bg hover:text-text",
                        )}
                        onClick={() => changeSection(section.value)}
                      >
                        <div className="flex items-center gap-2">
                          <Icon size={14} className={active ? "text-accent" : "text-text-soft"} />
                          <span className="font-medium">{section.label}</span>
                        </div>
                      </ShadcnButton>
                    );
                  })}
                </div>
              ))}
              {groups.length === 0 && (
                <p className="settings-layout__empty" role="status">
                  没有匹配的设置
                </p>
              )}
            </nav>
          </HomeSidebarList>
        </aside>

        <div className="settings-layout__viewport">
          <HomeSidebarList key={activeSection} label="设置内容">
            <div className="settings-layout__content">
              <section aria-label={SETTINGS_SECTIONS.find((item) => item.value === activeSection)?.label}>
                {activePanel(changeSection)}
              </section>
            </div>
          </HomeSidebarList>
        </div>
      </div>
    </Dialog>;
  }}</SettingsDraftBoundary>;
}

function SettingsPanelFallback() {
  return (
    <div className="grid min-h-48 place-items-center text-sm text-text-muted" role="status">
      正在加载设置…
    </div>
  );
}

export function SettingsRouteBridge() {
  const navigate = useNavigate();
  const params = useParams();
  const openSettings = useUiStore((state) => state.openSettings);

  useEffect(() => {
    openSettings(normalizeSettingsSection(params.section), null);
    navigate("/projects", { replace: true });
  }, [navigate, openSettings, params.section]);

  return null;
}

function normalizeSettingsSection(section: string | undefined): SettingsSection {
  if (section === "skills") return "skills";
  if (section === "scheduled-tasks") return "scheduled-tasks";
  if (section === "dsh-assistant") return "dsh-assistant";
  if (section === "agent") return "agent";
  if (section === "updates") {
    return "updates";
  }
  if (
    section === "page-width" ||
    section === "rich-text" ||
    section === "editor-appearance" ||
    section === "project-tags" ||
    section === "file-tags"
  ) {
    return "editor-appearance";
  }
  if (section === "contacts") {
    return "contacts";
  }
  if (section === "voice") {
    return "voice";
  }
  if (section === "ai" || section === "ai-models") {
    return "ai-models";
  }
  if (section === "ai-rewrite") {
    return "ai-rewrite";
  }
  if (section === "external-connections") {
    return "external-connections";
  }
  return "editor-appearance";
}
