import { Button as LayoutButton } from "../../ui/shadcn/button";
import {
  createContext, useLayoutEffect, useRef, useState,
  type MouseEvent, type PointerEvent, type ReactNode,
} from "react";
import {
  ChevronDown, ExternalLink, LayoutGrid, PanelLeftClose, PanelLeftOpen,
  Settings, X,
} from "lucide-react";
import mascot from "../../assets/home/nori-bust.png";
import { useUiStore } from "../../state/ui-store";
import { Button, Dialog, IconButton, SearchField, ToolbarButton } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "./layout-navigation.css";

export const LayoutChromeContext = createContext<{ start: ReactNode; search?: ReactNode; end: ReactNode } | null>(null);

type Project = { id: number; name: string };
interface ProjectControls {
  projects: Project[];
  activeProjectId: number | null;
  onOpenProject: (id: number) => void;
  onOpenWorkspace: () => void;
}

interface DockProps extends ProjectControls {
  onOpenSettings: () => void;
  onShowProjects: () => void;
  onHide: () => void;
  onPrefetchProject?: (id: number) => void;
  onProjectPointerDown: (id: number, event: PointerEvent) => void;
  onProjectContextMenu: (id: number, event: MouseEvent) => void;
  draggingProjectId?: number | null;
}

export function LayoutDock({
  projects, activeProjectId, onShowProjects, onOpenWorkspace, onOpenProject,
  onOpenSettings, onHide, onPrefetchProject, onProjectPointerDown,
  onProjectContextMenu, draggingProjectId,
}: DockProps) {
  const collapsed = useUiStore(state => state.projectSidebarCollapsed);
  const toggle = useUiStore(state => state.toggleProjectSidebarCollapsed);
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    selected.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeProjectId, projects.length]);

  // Colliding initials get a stable visible suffix in the open-project order.
  const initials = projects.map(({ name }) => Array.from(name.trim()).slice(0, 2).join(""));
  const counts = new Map<string, number>();
  return <nav className="layout-dock" aria-label="工作区与项目" data-tauri-drag-region>
    <Button variant="ghost" className="layout-dock__home" aria-label="工作区首页"
      aria-pressed={activeProjectId === null} onClick={onOpenWorkspace}>
      <img src={mascot} width={28} height={28} alt="" />
      <span aria-hidden="true" className="layout-dock__hint">工作区首页</span>
    </Button>
    <HomeSidebarList label="已打开的项目">
      {projects.map(({ name, id }, index) => {
        const short = initials[index];
        const count = (counts.get(short) ?? 0) + 1;
        counts.set(short, count);
        return <LayoutButton variant="layout" size="layout" type="button" key={id} ref={activeProjectId === id ? selected : null}
          className="layout-dock__project" aria-pressed={activeProjectId === id}
          data-dragging={draggingProjectId === id || undefined}
          aria-label={name} title={name} onClick={() => onOpenProject(id)}
          onFocus={() => onPrefetchProject?.(id)} onPointerEnter={() => onPrefetchProject?.(id)}
          onPointerDown={event => onProjectPointerDown(id, event)}
          onContextMenu={event => onProjectContextMenu(id, event)}>
          {short}{count > 1 && <sup>{count}</sup>}
        </LayoutButton>;
      })}
    </HomeSidebarList>
    <IconButton className="layout-dock__switch" aria-label={`项目 ${projects.length}，查看已打开的项目`}
      aria-haspopup="dialog" onClick={onShowProjects}>
      <LayoutGrid size={16} /><span>项目 {projects.length}</span>
      <span aria-hidden="true" className="layout-dock__hint">查看已打开的项目</span>
    </IconButton>
    {collapsed && <IconButton aria-label="展开目录" title="展开目录" onClick={toggle}><PanelLeftOpen size={16} /></IconButton>}
    <IconButton aria-label="隐藏整个侧栏" title="隐藏整个侧栏" onClick={onHide}><PanelLeftClose size={16} /></IconButton>
    <IconButton aria-label="设置" title="设置" onClick={onOpenSettings}><Settings size={16} /></IconButton>
  </nav>;
}

export function LayoutStart({ hidden, projectCount, projectName, onRestore, onShowProjects, onOpenWorkspace }: {
  hidden: boolean;
  projectCount?: number;
  projectName?: string;
  onRestore: () => void;
  onShowProjects: () => void;
  onOpenWorkspace: () => void;
}) {
  const collapsed = useUiStore(state => state.projectSidebarCollapsed);
  if (!hidden && !collapsed) return null;
  return <div className="layout-start">
    {hidden && <>
      <IconButton aria-label="显示侧栏" title="显示侧栏" onClick={onRestore}><PanelLeftOpen size={16} /></IconButton>
      <ToolbarButton aria-label="工作区首页" title="工作区首页" onClick={onOpenWorkspace}>
        <LayoutGrid size={16} /><span>工作区</span>
      </ToolbarButton>
    </>}
    <ToolbarButton aria-label="切换项目" title="切换项目" onClick={onShowProjects}>
      <span>{projectName || `项目 ${projectCount ?? 0}`}</span><ChevronDown size={16} />
    </ToolbarButton>
  </div>;
}

export function LayoutProjectPicker({
  projects, activeProjectId, onClose, onOpenProject, onOpenWorkspace, onDetachProject, onCloseProject,
}: ProjectControls & {
  onClose: () => void;
  onCloseProject: (id: number) => void;
  onDetachProject: (id: number) => void;
}) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const results = projects.filter(project => project.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <Dialog open title={`已打开的项目（${projects.length}）`} onClose={onClose} initialFocusRef={input}
    bodyClassName="layout-picker" widthClassName="max-w-md">
    <SearchField ref={input} aria-label="查找已打开的项目" placeholder="查找已打开的项目" value={query}
      onChange={event => setQuery(event.target.value)}
      onKeyDown={event => {
        if (!event.nativeEvent.isComposing && event.key === "Enter" && results[0]) {
          onClose(); onOpenProject(results[0].id);
        }
      }} />
    <HomeSidebarList label="已打开的项目列表" searchKey={query}>
      {results.map(({ id, name }) => <div className="layout-picker__row" key={id}>
        <Button variant="ghost" aria-pressed={activeProjectId === id} onClick={() => { onClose(); onOpenProject(id); }}>
          <span className="truncate">{name}</span>
        </Button>
        <IconButton aria-label={"在新窗口中打开 " + name} title="在新窗口中打开"
          onClick={() => { onClose(); onDetachProject(id); }}><ExternalLink size={15} /></IconButton>
        <IconButton aria-label={"关闭 " + name} title="关闭项目"
          onClick={() => { onClose(); onCloseProject(id); }}><X size={15} /></IconButton>
      </div>)}
      {!results.length && <p className="px-2 py-4 text-ui text-text-muted">没有匹配的已打开项目</p>}
    </HomeSidebarList>
    <Button variant="ghost" leadingIcon={<LayoutGrid size={15} />} onClick={() => { onClose(); onOpenWorkspace(); }}>
      工作区首页 · 查看全部项目
    </Button>
  </Dialog>;
}
