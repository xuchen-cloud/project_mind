import { Button as LayoutButton } from "../../ui/shadcn/button";
import { Input as LayoutInput } from "../../ui/shadcn/input";
import { useModernLayout, useLayoutMode } from "../../state/layout-mode";
import { DirectoryFilter } from "./DirectoryFilter";
import { withWorkspaceBinding } from "../../lib/workspace-operation";
import { usePrefetchFileApplications } from "../../hooks/useFileApplications";
import { useFocusedProjectContent } from "./useFocusedProjectContent";
import { RecordIcon } from "../icons/ContentTypeIcon";
import { SidebarTagItem } from "./SidebarTagItem";
import { HomeSidebarList } from "./HomeSidebarList";
import { HomeProjectFiles } from "./HomeProjectFiles";
import { LazySidebarSessions } from "./LazySidebarSessions";
import { HomeSidebarFooter, HomeWorkspaceIdentity } from "./HomeWorkspaceIdentity";
import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, Compass, Mic, Plus, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import type { NoteRecord } from "../../lib/types";
import { queryKeys } from "../../lib/queryKeys";
import { projectMindApi } from "../../services/projectMindApi";
import { useUiStore, PROJECT_SIDEBAR_WIDTH_MAX_PX, PROJECT_SIDEBAR_WIDTH_MIN_PX } from "../../state/ui-store";
import { SidebarTabs, ListPinIndicator, ActionContextMenu, ResizeHandle, SearchField } from "../../ui/components";
import { useFeedbackStore } from "../../state/feedback-store";
import nori from "../../assets/home/nori-bust.png";
import { recordPinScope, useListPins } from "../../state/list-pins-store";
import { sortPinnedByUpdatedAt } from "../../lib/list-order";
import "./project-navigation.css";

export function HomeProjectSidebar({
  projectId, projectName, workspaceRoot, project, documents, records, selectedTagId,
  onTagChange, onOpenProject, onShowProjects, onOpenWorkspace, onOpenRecord, onCreateRecord, onCreateVoiceRecord, creatingVoiceRecord = false, onRenameRecord, onDeleteRecord,
}: {
  projectId: number;
  projectName: string;
  workspaceRoot: string;
  project: NonNullable<ComponentProps<typeof HomeProjectFiles>["project"]>;
  documents: ComponentProps<typeof HomeProjectFiles>["documents"];
  records: NoteRecord[];
  selectedTagId: number | null;
  onTagChange: (tagId: number | null) => void;
  onOpenProject: () => void;
  onShowProjects?: () => void;
  onOpenWorkspace: () => void;
  onOpenRecord: (recordId: number) => void;
  onCreateRecord: () => void;
  onCreateVoiceRecord?: () => void;
  creatingVoiceRecord?: boolean;
  onRenameRecord?: (id: number, title: string) => Promise<unknown>;
  onDeleteRecord?: (id: number) => Promise<unknown>;
}) {
  const modern = useModernLayout();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const modernWidth = useLayoutMode(state => state.railWidth);
  const resizeModern = useLayoutMode(state => state.resizeRail);
  const [directoryTab, setDirectoryTab] = useState<"records" | "files">("records");
  const queryClient = useQueryClient();
  usePrefetchFileApplications(workspaceRoot, projectId, documents ?? []);
  const { activeRecordId, activeSessionId, activeFileId, activeRelativePath } = useFocusedProjectContent(workspaceRoot, projectId);
  useEffect(() => {
    if (activeFileId != null) setDirectoryTab("files");
    else if (activeRecordId != null) setDirectoryTab("records");
  }, [activeFileId, activeRecordId, projectId]);
  const { projectSidebarCollapsed, projectSidebarWidthPx, toggleProjectSidebarCollapsed, setProjectSidebarWidthPx } = useUiStore();
  const pushToast = useFeedbackStore(state => state.pushToast);
  const [query, setQuery] = useState("");
  const { pinnedIds, isPinned, togglePin } = useListPins(workspaceRoot, recordPinScope(projectId));
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<{ id: number; title: string } | null>(null);
  const tagsQuery = useQuery({
    queryKey: queryKeys.projectTags.project(projectId),
    queryFn: () => withWorkspaceBinding(queryClient, binding => projectMindApi.projectTagSettingsGet({ projectId }, binding)),
    staleTime: Infinity,
  });
  const visibleRecords = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return sortPinnedByUpdatedAt(records.filter(record =>
      (selectedTagId === null || record.tags?.some(tag => tag.id === selectedTagId)) &&
      (!normalized || [record.title ?? "", record.contentMarkdown, ...(record.tags ?? []).map(tag => tag.label)].some(text => text.toLocaleLowerCase().includes(normalized)))
    ), pinnedIds);
  }, [query, records, pinnedIds, selectedTagId]);
  return <>{projectSidebarCollapsed && !modern ? <aside className="sidebar-dock sidebar-dock--left"><LayoutButton variant="layout" size="layout" type="button" className="sidebar-dock__surface" aria-label="展开项目侧边栏" onClick={toggleProjectSidebarCollapsed}><Compass size={18} /></LayoutButton></aside> : null}<aside className="home-side project-navigation" hidden={projectSidebarCollapsed} style={{ width: modern ? modernWidth : projectSidebarWidthPx, display: projectSidebarCollapsed ? "none" : undefined }} aria-label="项目导航侧边栏">
    <ResizeHandle label="调整项目侧边栏宽度" edge="right" value={modern ? modernWidth : projectSidebarWidthPx} min={modern ? 184 : PROJECT_SIDEBAR_WIDTH_MIN_PX} max={PROJECT_SIDEBAR_WIDTH_MAX_PX} onChange={modern ? resizeModern : setProjectSidebarWidthPx} className="right-0" />
    <div className="home-side__brand">{!modern ? <img className="home-side__mascot" src={nori} alt="" /> : null}{modern ? <LayoutButton variant="layout" size="layout" type="button" className="home-side__identity-title" title={projectName} onClick={onOpenProject}>{projectName}</LayoutButton> : <HomeWorkspaceIdentity projectName={projectName} onOpenProject={onOpenProject} onOpenWorkspace={onOpenWorkspace} />}{modern && onShowProjects && <LayoutButton variant="layout" size="layout" type="button" aria-label="切换项目" title="切换项目" onClick={onShowProjects}><ChevronDown size={14} /></LayoutButton>}<LayoutButton variant="layout" size="layout" type="button" aria-label="收起项目侧边栏" onClick={toggleProjectSidebarCollapsed}><ChevronLeft size={17} /></LayoutButton></div>
    <div className="project-navigation__search" hidden={modern && !filtersOpen}><SearchField aria-label={modern ? "筛选目录" : "搜索项目内容"} placeholder={modern ? "筛选目录" : "搜索记录、会话和文件"} value={query} onChange={event => setQuery(event.target.value)} /></div>
    <section className="project-navigation__tags" aria-label="项目标签" hidden={modern && !filtersOpen}>
      <HomeSidebarList label="项目标签列表"><div className="project-navigation__tag-cloud">
        <LayoutButton variant="layout" size="layout" type="button" className="entity-tag-chip entity-tag-chip--interactive" aria-pressed={selectedTagId === null} onClick={() => onTagChange(null)}>全部</LayoutButton>
        {(tagsQuery.data?.tags ?? []).map(tag => <SidebarTagItem key={tag.id} appearance="chip" tag={tag} projectId={projectId} selected={selectedTagId === tag.id} onSelect={onTagChange} />)}
      </div></HomeSidebarList>
      {tagsQuery.isError ? <LayoutButton variant="layout" size="layout" type="button" className="home-side__empty" onClick={() => void tagsQuery.refetch()}>标签加载失败，点击重试</LayoutButton> : null}
    </section>
    {modern ? <SidebarTabs appearance="directory" className="modern-project-nav__tabs" ariaLabel="项目目录" value={directoryTab} onValueChange={setDirectoryTab} options={(["records", "files"] as const).map(tab => ({ value: tab, label: tab === "records" ? "记录" : "文件", id: `project-directory-${projectId}-${tab}-tab`, controls: `project-directory-${projectId}-${tab}` }))} /> : null}
    {modern && <div className="modern-project-nav__actions">
      <DirectoryFilter open={filtersOpen} onChange={setFiltersOpen} active={!!query.trim() || selectedTagId !== null} />
      <div>{directoryTab === "records" && <>{onCreateVoiceRecord && <LayoutButton variant="layout" size="layout" type="button" aria-label="新增语音记录" title="新增语音记录" disabled={creatingVoiceRecord} onClick={onCreateVoiceRecord}><Mic size={15}/></LayoutButton>}<LayoutButton variant="layout" size="layout" type="button" aria-label="新增记录" title="新增记录" onClick={onCreateRecord}><Plus size={15}/></LayoutButton></>}</div>
    </div>}
    <div className="project-navigation__modules">
      <section hidden={modern && directoryTab !== "records"} id={`project-directory-${projectId}-records`} className="project-navigation__section" aria-label="项目记录">
        <div className="home-side__heading" hidden={modern}><span>记录</span><div className="home-side__heading-actions">
          {onCreateVoiceRecord ? <LayoutButton variant="layout" size="layout" type="button" aria-label="新增语音记录" title="新增语音记录" disabled={creatingVoiceRecord} onClick={onCreateVoiceRecord}><Mic size={16} /></LayoutButton> : null}
          <LayoutButton variant="layout" size="layout" type="button" aria-label="新增记录" onClick={onCreateRecord}><Plus size={16} /></LayoutButton>
        </div></div>
        <HomeSidebarList label="项目记录列表" searchKey={`${query}:${selectedTagId}`}>
          {visibleRecords.map(record => editing?.id === record.id ? <LayoutInput data-appearance="layout" key={record.id} className="home-side__rename" aria-label="重命名记录" autoFocus value={editing.title} onChange={event => setEditing({ ...editing, title: event.target.value })}
            onBlur={() => { if (editing.title.trim() !== (records.find(record => record.id === editing.id)?.title ?? "").trim()) void onRenameRecord?.(editing.id, editing.title).catch(error => pushToast({ tone: "error", title: "重命名记录失败", detail: String(error) })); setEditing(null); }} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setEditing(null); }} /> :
            <LayoutButton variant="layout" size="layout" key={record.id} type="button" className={`home-side__item ${record.id === activeRecordId ? "is-active" : ""}`} title={record.title?.trim() || "未命名记录"} aria-current={record.id === activeRecordId ? "page" : undefined}
              onKeyDown={event => {
                if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu({ id: record.id, x: rect.left + 12, y: rect.bottom + 6 });
              }}
              onContextMenu={event => { event.preventDefault(); setMenu({ id: record.id, x: event.clientX, y: event.clientY }); }}
              onClick={() => onOpenRecord(record.id)}>{!modern && <RecordIcon size={12} isVoice={record.isVoice} />}<span className="min-w-0 flex-1 truncate">{record.title?.trim() || "未命名记录"}</span>{modern && record.isVoice && <RecordIcon size={14} isVoice aria-label="语音记录" />}{isPinned(record.id) ? <ListPinIndicator /> : null}</LayoutButton>)}
          {!visibleRecords.length ? <p className="home-side__empty">{query.trim() || selectedTagId !== null ? "没有匹配的记录" : "暂无记录"}</p> : null}
        </HomeSidebarList>
      </section>
      {!modern ? <LazySidebarSessions activeSessionId={activeSessionId} workspaceRoot={workspaceRoot} projectId={projectId} query={query} enabled={!projectSidebarCollapsed} /> : null}
      <section hidden={modern && directoryTab !== "files"} id={`project-directory-${projectId}-files`} className="project-navigation__section project-navigation__files" aria-label="项目文件导航"><HomeProjectFiles activeFileId={activeFileId} activeRelativePath={activeRelativePath} fileScope={{ workspaceRoot, projectId: project.id, rootPath: project.rootPath, name: project.name }} documents={documents} filter={{ query, tagId: selectedTagId }} /></section>
    </div>
    {!modern ? <HomeSidebarFooter /> : null}
    {menu ? <ActionContextMenu ariaLabel="记录操作" x={menu.x} y={menu.y} onClose={() => setMenu(null)} actions={[
      { label: isPinned(menu.id) ? "取消置顶" : "置顶", icon: isPinned(menu.id) ? PinOff : Pin, onSelect: () => togglePin(menu.id) },
      { label: "重命名", icon: Pencil, disabled: !onRenameRecord, onSelect: () => setEditing({ id: menu.id, title: records.find(record => record.id === menu.id)?.title ?? "" }) },
      { label: "删除记录", icon: Trash2, tone: "danger", disabled: !onDeleteRecord, onSelect: () => { void onDeleteRecord?.(menu.id).catch(error => pushToast({ tone: "error", title: "删除记录失败", detail: String(error) })); } },
    ]} /> : null}
  </aside></>;
}
