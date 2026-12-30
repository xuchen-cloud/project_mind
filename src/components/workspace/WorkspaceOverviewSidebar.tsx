import { Button as LayoutButton } from "../../ui/shadcn/button";
import { Input as LayoutInput } from "../../ui/shadcn/input";
import { useLayoutMode } from "../../state/layout-mode";
import { DirectoryFilter } from "../home/DirectoryFilter";
import { useListPins } from "../../state/list-pins-store";
import { sortPinnedByUpdatedAt } from "../../lib/list-order";
import { useFeedbackStore } from "../../state/feedback-store";
import { getRovingTabTargetIndex } from "../../ui/rovingTabs";
import { LazySidebarSessions } from "../home/LazySidebarSessions";
import { useFocusedProjectContent } from "../home/useFocusedProjectContent";
import { RecordIcon } from "../icons/ContentTypeIcon";
import { SidebarTagItem } from "../home/SidebarTagItem";
import { HomeSidebarList } from "../home/HomeSidebarList";
import { useContentOwnerMoveDialog } from "../shared/ContentOwnerMoveDialog";
import { HomeSidebarSplit } from "../home/HomeSidebarSplit";
import { HomeSidebarFooter, HomeWorkspaceIdentity } from "../home/HomeWorkspaceIdentity";
import { ArchivedProjectsDialog } from "./ArchivedProjectsDialog";
import { ProjectHomeIcon } from "../home/HomeCover";
import {
Archive,
PanelLeft, ChevronLeft,
ExternalLink,
FolderKanban,
FolderInput,
Pencil, Pin, PinOff,
Plus,
Trash2
} from "lucide-react";
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import noriBust from "../../assets/home/nori-bust.png";
import type { DocumentRecord,ProjectListItem,TagColorKey } from "../../lib/types";
import {
PROJECT_SIDEBAR_WIDTH_MAX_PX,
PROJECT_SIDEBAR_WIDTH_MIN_PX,
useUiStore,
} from "../../state/ui-store";
import {
SidebarTabs, ListPinIndicator, ActionContextMenu,
Button,
Dialog,
ResizeHandle,
SearchField,
type ContextMenuAction
} from "../../ui/components";
import { cn } from "../../ui/lib/cn";
import "../home/project-navigation.css";

import "./workspace-navigation.css";

const HomeProjectFiles = lazy(() => import("../home/HomeProjectFiles").then(module => ({ default: module.HomeProjectFiles })));

export interface WorkspaceOverviewSidebarRecordItem {
  id: number;
  isVoice?: boolean;
  title?: string | null;
  contentMarkdown: string;
  tags: Array<{ id: number; label: string; colorKey: TagColorKey }>;
  updatedAt: string;
}

interface WorkspaceOverviewSidebarProps {
  section?: "records" | "files" | "manage";
  workspaceRootPath: string;
  projects: ProjectListItem[];
  archivedProjects: ProjectListItem[];
  records: WorkspaceOverviewSidebarRecordItem[];
  documents?: DocumentRecord[];
  availableTags?: Array<{ id: number; label: string; colorKey: TagColorKey }>;
  activeRecordId?: number | null;
  recordQuery: string;
  onRecordQueryChange: (value: string) => void;
  activeRecordTagId: number | null;
  onActiveRecordTagIdChange: (tagId: number | null) => void;
  onOpenOverview: () => void;
  onOpenProject: (projectId: number) => void;
  onPrefetchProject?: (projectId: number) => void;
  onOpenProjectInNewWindow: (projectId: number) => void;
  onCreateProject: () => void;
  createProjectPending?: boolean;
  onOpenArchivedProject: (projectId: number) => void;
  onRestoreArchivedProject: (projectId: number) => void;
  onRenameProject: (project: ProjectListItem, name: string) => Promise<unknown> | unknown;
  onArchiveProject: (projectId: number) => void;
  onDeleteProject: (project: ProjectListItem) => void;
  onOpenRecord: (recordId: number) => void;
  onFocusRecord?: (recordId: number) => void;
  onCreateRecord: () => void;
  onRenameRecord?: (
    record: WorkspaceOverviewSidebarRecordItem,
    title: string,
  ) => Promise<unknown> | unknown;
  onDeleteRecord?: (
    record: WorkspaceOverviewSidebarRecordItem,
  ) => Promise<unknown> | unknown;
}

export function WorkspaceOverviewSidebar({
  section,
  workspaceRootPath,
  projects,
  archivedProjects,
  records,
  documents = [],
  availableTags = [],
  activeRecordId,
  recordQuery,
  onRecordQueryChange,
  activeRecordTagId,
  onActiveRecordTagIdChange,
  onOpenOverview,
  onOpenProject,
  onPrefetchProject,
  onOpenProjectInNewWindow,
  onCreateProject,
  createProjectPending = false,
  onOpenArchivedProject,
  onRestoreArchivedProject,
  onRenameProject,
  onArchiveProject,
  onDeleteProject,
  onOpenRecord,
  onCreateRecord,
  onRenameRecord,
  onDeleteRecord,
}: WorkspaceOverviewSidebarProps) {
  const modernWidth = useLayoutMode(state => state.railWidth);
  const resizeModern = useLayoutMode(state => state.resizeRail);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const compact = section === "records" || section === "files";
  const projectPins = useListPins(workspaceRootPath, "projects");
  const recordPins = useListPins(workspaceRootPath, "workspace-records");
  const { canMove, openMove, moveDialog } = useContentOwnerMoveDialog(workspaceRootPath, null);
  const [recordContextMenu, setRecordContextMenu] = useState<{ recordId: number; x: number; y: number } | null>(null);
  const [editingRecordId, setEditingRecordId] = useState<number | null>(null);
  const [recordTitleDraft, setRecordTitleDraft] = useState("");
  const recordRenamePending = useRef<number | null>(null);
  const recordContextRecord = records.find(record => record.id === recordContextMenu?.recordId);
  function cancelRenameRecord() {
    recordRenamePending.current = null;
    setEditingRecordId(null);
  }
  async function runRecordAction(action: () => unknown, title: string) {
    try { await action(); } catch (error) {
      useFeedbackStore.getState().pushToast({ tone: "error", title, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  function commitRenameRecord(record: WorkspaceOverviewSidebarRecordItem) {
    if (recordRenamePending.current !== record.id) return;
    const title = recordTitleDraft.trim();
    cancelRenameRecord();
    if (!title || title === (record.title ?? "").trim() || !onRenameRecord) return;
    void runRecordAction(() => onRenameRecord(record, title), "重命名记录失败");
  }
  const recordContextMenuActions: ContextMenuAction[] = recordContextRecord ? [
    { label: recordPins.isPinned(recordContextRecord.id) ? "取消置顶" : "置顶", icon: recordPins.isPinned(recordContextRecord.id) ? PinOff : Pin,
      onSelect: () => { recordPins.togglePin(recordContextRecord.id); setRecordContextMenu(null); } },
    ...(onRenameRecord ? [{ label: "重命名", icon: Pencil, onSelect: () => {
      recordRenamePending.current = recordContextRecord.id;
      setEditingRecordId(recordContextRecord.id); setRecordTitleDraft(recordContextRecord.title ?? ""); setRecordContextMenu(null);
    } }] : []),
    { label: "移动到…", icon: FolderInput, disabled: !canMove, onSelect: () => {
      setRecordContextMenu(null); openMove({ kind: "record", id: recordContextRecord.id });
    } },
    ...(onDeleteRecord ? [{ label: "删除记录", icon: Trash2, tone: "danger" as const, onSelect: () => {
      setRecordContextMenu(null); void runRecordAction(() => onDeleteRecord(recordContextRecord), "删除记录失败");
    } }] : []),
  ] : [];
  const focused = useFocusedProjectContent(workspaceRootPath, null);
  const selectedRecordId = focused.activeRecordId ?? activeRecordId;
  const {
    projectSidebarCollapsed,
    projectSidebarWidthPx,
    toggleProjectSidebarCollapsed,
    setProjectSidebarWidthPx,
    workspaceProjectQuery: projectQuery,
    setWorkspaceProjectQuery: setProjectQuery,
  } = useUiStore();
  const [projectContextMenu, setProjectContextMenu] = useState<{
    projectId: number;
    x: number;
    y: number;
  } | null>(null);
  const [editingProjectId, setEditingProjectId] = useState<number | null>(null);
  const [projectNameDraft, setProjectNameDraft] = useState("");
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [deleteConfirmProject, setDeleteConfirmProject] = useState<ProjectListItem | null>(null);
  const normalizedProjectQuery = projectQuery.trim().toLowerCase();

  const filteredProjects = useMemo(
    () =>
      sortPinnedByUpdatedAt(projects.filter((project) =>
        !normalizedProjectQuery || project.name.toLowerCase().includes(normalizedProjectQuery),
      ), projectPins.pinnedIds),
    [normalizedProjectQuery, projects, projectPins.pinnedIds],
  );

  const filteredRecords = useMemo(() => {
    const query = recordQuery.trim().toLowerCase();
    return sortPinnedByUpdatedAt(records.filter((record) =>
      (activeRecordTagId === null || record.tags.some((tag) => tag.id === activeRecordTagId)) &&
      (!query || [record.title ?? "", record.contentMarkdown, ...record.tags.map((tag) => tag.label)]
        .some((text) => text.toLowerCase().includes(query))),
    ), recordPins.pinnedIds);
  }, [records, recordQuery, activeRecordTagId, recordPins.pinnedIds]);

  const projectContextProject = projectContextMenu
    ? projects.find((project) => project.id === projectContextMenu.projectId) ?? null
    : null;

  function beginRenameProject(project: ProjectListItem) {
    setProjectContextMenu(null);
    setEditingProjectId(project.id);
    setProjectNameDraft(project.name);
  }

  function cancelRenameProject() {
    setEditingProjectId(null);
    setProjectNameDraft("");
  }

  function commitRenameProject(project: ProjectListItem) {
    const nextName = projectNameDraft.trim();
    cancelRenameProject();
    if (!nextName || nextName === project.name) {
      return;
    }
    void onRenameProject(project, nextName);
  }

  const projectContextMenuActions = useMemo<ContextMenuAction[]>(
    () =>
      projectContextProject
        ? [
            { label: projectPins.isPinned(projectContextProject.id) ? "取消置顶" : "置顶",
              icon: projectPins.isPinned(projectContextProject.id) ? PinOff : Pin,
              onSelect: () => { projectPins.togglePin(projectContextProject.id); setProjectContextMenu(null); } },
            {
              label: "重命名",
              icon: Pencil,
              onSelect: () => beginRenameProject(projectContextProject),
            },
            {
              label: "归档",
              icon: Archive,
              onSelect: () => {
                onArchiveProject(projectContextProject.id);
                setProjectContextMenu(null);
              },
            },
            {
              label: "在新窗口中打开",
              icon: ExternalLink,
              onSelect: () => {
                onOpenProjectInNewWindow(projectContextProject.id);
                setProjectContextMenu(null);
              },
            },
            { type: "separator" },
            {
              label: "删除",
              icon: Trash2,
              tone: "danger",
              onSelect: () => {
                setDeleteConfirmProject(projectContextProject);
                setProjectContextMenu(null);
              },
            },
          ]
        : [],
    [onArchiveProject, onDeleteProject, onOpenProjectInNewWindow, projectContextProject, projectPins],
  );

  if (projectSidebarCollapsed) {
    if (section) return null;
    return (
      <aside className="sidebar-dock sidebar-dock--left" aria-label="工作区导航侧边栏">
        <LayoutButton variant="layout" size="layout"
          type="button"
          title={`展开 Workspace 侧边栏\n${workspaceRootPath}`}
          aria-label="展开工作区侧边栏"
          className="sidebar-dock__surface sidebar-dock__surface--icon-only"
          onClick={toggleProjectSidebarCollapsed}
        >
          <span className="sidebar-dock__icon">
            <FolderKanban size={16} />
          </span>
        </LayoutButton>
      </aside>
    );
  }

  return (
    <aside
      className="home-side workspace-navigation"
      data-section={section}
      style={{ width: compact ? modernWidth : projectSidebarWidthPx }}
      aria-label="工作区导航侧边栏"
    >
      <ResizeHandle
        label="调整工作区侧边栏宽度"
        edge="right"
        value={compact ? modernWidth : projectSidebarWidthPx}
        min={compact ? 184 : PROJECT_SIDEBAR_WIDTH_MIN_PX}
        max={PROJECT_SIDEBAR_WIDTH_MAX_PX}
        onChange={compact ? resizeModern : setProjectSidebarWidthPx}
        className="right-0"
      />

      <div data-tauri-drag-region className="home-side__top"><LayoutButton variant="layout" size="layout" type="button" aria-label="切换左侧栏" aria-expanded={true} onClick={toggleProjectSidebarCollapsed}><PanelLeft size={16} /></LayoutButton></div>
      <div className="home-side__brand"><img className="home-side__mascot" src={noriBust} alt="" /><HomeWorkspaceIdentity onOpenWorkspace={onOpenOverview} /><LayoutButton variant="layout" size="layout" type="button" aria-label="收起工作区侧边栏" onClick={toggleProjectSidebarCollapsed}><ChevronLeft size={17} /></LayoutButton></div>

      <HomeSidebarSplit key={workspaceRootPath} storageKey={`home-sidebar-split:workspace:${workspaceRootPath}`} upper={<><div className="home-side__heading"><span>项目</span><div className="home-side__heading-actions"><LayoutButton variant="layout" size="layout" type="button" className="home-side__workspace-action" aria-label="新建项目" title="新建项目" disabled={createProjectPending} onClick={onCreateProject}><Plus size={13} /></LayoutButton></div></div>
              <SearchField className="home-side__search" aria-label="搜索项目" placeholder="搜索项目" value={projectQuery} onChange={(event) => setProjectQuery(event.target.value)} />
              <HomeSidebarList label="项目列表" searchKey={projectQuery}>
                {filteredProjects.length > 0 ? (
                  filteredProjects.map((project) => {
                    const isEditing = editingProjectId === project.id;

                    return (
                      <LayoutButton variant="layout" size="layout"
                        key={project.id}
                        type="button"
                        className="home-side__project"
                        onClick={() => {
                          if (!isEditing) {
                            onOpenProject(project.id);
                          }
                        }}
                        onPointerEnter={() => onPrefetchProject?.(project.id)}
                        onFocus={() => onPrefetchProject?.(project.id)}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          if (isEditing) {
                            return;
                          }
                          setRecordContextMenu(null);
                          setProjectContextMenu({
                            projectId: project.id,
                            x: event.clientX,
                            y: event.clientY,
                          });
                        }}
                      >
                        <span className="home-side__project-icon">
                          <ProjectHomeIcon rootPath={project.rootPath} size={18} />
                        </span>
                        <span className="min-w-0 flex-1">
                          {isEditing ? (
                            <LayoutInput data-appearance="layout"
                              autoFocus
                              value={projectNameDraft}
                              className="inline-object-input h-6 min-w-0 w-full px-1.5 text-body font-medium text-text outline-none"
                              onChange={(event) => setProjectNameDraft(event.target.value)}
                              onClick={(event) => event.stopPropagation()}
                              onBlur={() => commitRenameProject(project)}
                              onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  cancelRenameProject();
                                } else if (event.key === "Enter") {
                                  event.preventDefault();
                                  commitRenameProject(project);
                                }
                              }}
                            />
                          ) : (
                            <p
                              className="truncate text-body font-medium text-text"
                              onDoubleClick={(event) => {
                                event.stopPropagation();
                                beginRenameProject(project);
                              }}
                            >
                              {project.name}
                            </p>
                          )}

                        </span>
                        {projectPins.isPinned(project.id) ? <ListPinIndicator /> : null}
                      </LayoutButton>
                    );
                  })
                ) : (
                  <p className="rounded-[var(--radius-8)] border border-dashed border-border px-3 py-4 text-ui text-text-soft">
                    没有匹配的项目。
                  </p>
                )}
              </HomeSidebarList>

        </>} lower={<WorkspaceContentNavigation key={workspaceRootPath} section={section}
          sessions={<LazySidebarSessions workspaceRoot={workspaceRootPath} projectId={null} query="" enabled={!!workspaceRootPath} activeSessionId={focused.activeSessionId} />}
          records={<>

          <div className={section ? "modern-project-nav__actions" : "home-side__heading"}>
            {section ? <DirectoryFilter open={filtersOpen} onChange={setFiltersOpen}
              active={!!recordQuery.trim() || activeRecordTagId !== null} /> : <span>记录</span>}
            <LayoutButton variant="layout" size="layout" type="button" className="home-side__workspace-action" aria-label="新增工作区记录" title="新增记录" onClick={onCreateRecord}><Plus size={13} /></LayoutButton>
          </div>
          <div className="project-navigation__search" hidden={compact && !filtersOpen}>
            <SearchField aria-label="搜索工作区记录" placeholder="搜索记录" value={recordQuery} onChange={(event) => onRecordQueryChange(event.target.value)} />
          </div>
          <section className="project-navigation__tags" aria-label="工作区标签" hidden={compact && !filtersOpen}>
            <HomeSidebarList label="工作区标签列表">
              <div className="project-navigation__tag-cloud">
                <LayoutButton variant="layout" size="layout" type="button" className="entity-tag-chip entity-tag-chip--interactive" aria-pressed={activeRecordTagId === null} onClick={() => onActiveRecordTagIdChange(null)}>全部</LayoutButton>
                {availableTags.map((tag) => <SidebarTagItem key={tag.id} appearance="chip" tag={tag} projectId={null} selected={activeRecordTagId === tag.id} onSelect={onActiveRecordTagIdChange} />)}
              </div>
            </HomeSidebarList>
          </section>
          <HomeSidebarList label="工作区记录列表" searchKey={`${recordQuery}:${activeRecordTagId}`}>
            {filteredRecords.map((record) => editingRecordId === record.id ? (
              <div key={record.id} className={cn("home-side__item", record.id === selectedRecordId && "is-active")}>
                <LayoutInput data-appearance="layout" autoFocus aria-label="记录名称" className="inline-object-input min-w-0 flex-1"
                  value={recordTitleDraft} onChange={event => setRecordTitleDraft(event.target.value)}
                  onBlur={() => commitRenameRecord(record)}
                  onKeyDown={event => { if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Escape") { event.preventDefault(); cancelRenameRecord(); }
                    else if (event.key === "Enter") { event.preventDefault(); commitRenameRecord(record); }
                  }} />
              </div>
            ) : (
              <LayoutButton variant="layout" size="layout" key={record.id} type="button" className={cn("home-side__item", record.id === selectedRecordId && "is-active")}
                aria-current={record.id === selectedRecordId ? "page" : undefined}
                title={record.title?.trim() || "未命名记录"} onClick={() => onOpenRecord(record.id)}
                onKeyDown={event => {
                  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setProjectContextMenu(null);
                  setRecordContextMenu({ recordId: record.id, x: rect.left + 12, y: rect.bottom + 6 });
                }}
                onContextMenu={event => { event.preventDefault(); setProjectContextMenu(null); setRecordContextMenu({ recordId: record.id, x: event.clientX, y: event.clientY }); }}>
                {!section && <RecordIcon size={16} isVoice={record.isVoice} />}
                <span className="min-w-0 flex-1 truncate">{record.title?.trim() || "未命名记录"}</span>
                {section && record.isVoice && <RecordIcon size={14} isVoice aria-label="语音记录" />}
                {recordPins.isPinned(record.id) ? <ListPinIndicator /> : null}
              </LayoutButton>
            ))}
            {!filteredRecords.length ? <p className="home-side__empty">{recordQuery.trim() || activeRecordTagId !== null ? "没有匹配的记录" : "暂无记录"}</p> : null}
          </HomeSidebarList>
        </>}
          files={<Suspense fallback={<p role="status" className="home-side__empty">正在加载文件…</p>}><HomeProjectFiles fileScope={{ workspaceRoot: workspaceRootPath, projectId: null, rootPath: `${workspaceRootPath.replace(/[\\/]+$/, "")}/files`, name: "工作区" }}
            documents={documents} activeFileId={focused.activeFileId} activeRelativePath={focused.activeRelativePath} /></Suspense>} />} />

      {section ? (section === "manage" &&
        <Button variant="ghost" leadingIcon={<Archive size={15} />} onClick={() => setArchiveDialogOpen(true)}>归档项目</Button>
      ) : <HomeSidebarFooter onOpenArchivedProjects={() => setArchiveDialogOpen(true)} />}
      {moveDialog}
      {recordContextMenu ? <ActionContextMenu x={recordContextMenu.x} y={recordContextMenu.y} actions={recordContextMenuActions} ariaLabel="记录操作" onClose={() => setRecordContextMenu(null)} /> : null}
      {projectContextMenu ? (
        <ActionContextMenu
          x={projectContextMenu.x}
          y={projectContextMenu.y}
          actions={projectContextMenuActions}
          ariaLabel="项目操作"
          onClose={() => setProjectContextMenu(null)}
        />
      ) : null}

      <Dialog
        open={deleteConfirmProject !== null}
        title="删除项目"
        description="删除后项目目录会移到废纸篓，项目中的 Record、Todo 和文件关联也会从当前 Workspace 移除。"
        widthClassName="max-w-lg"
        onClose={() => setDeleteConfirmProject(null)}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setDeleteConfirmProject(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                if (!deleteConfirmProject) {
                  return;
                }

                onDeleteProject(deleteConfirmProject);
                setDeleteConfirmProject(null);
              }}
            >
              删除项目
            </Button>
          </>
        }
      >
        <div className="grid gap-3">
          <div className="rounded-[var(--radius-8)] border border-danger/30 bg-danger/8 px-4 py-3">
            <p className="text-body font-medium text-text">
              {deleteConfirmProject?.name}
            </p>
            <p className="mt-1 break-all text-ui leading-5 text-text-soft">
              {deleteConfirmProject?.rootPath}
            </p>
          </div>
          <p className="text-ui leading-6 text-text-muted">
            请确认你确实要删除这个项目。这个操作会立即执行。
          </p>
        </div>
      </Dialog>

      <ArchivedProjectsDialog
        open={archiveDialogOpen}
        projects={archivedProjects}
        onClose={() => setArchiveDialogOpen(false)}
        onOpenProject={onOpenArchivedProject}
        onRestoreProject={onRestoreArchivedProject}
      />
    </aside>
  );
}

const CONTENT_TABS = [
  { id: "sessions", label: "会话" },
  { id: "records", label: "记录" },
  { id: "files", label: "文件" },
] as const;
type ContentNavigationTab = typeof CONTENT_TABS[number]["id"];

/** Keep visited lists mounted so switching navigation never discards a draft or scroll position. */
function WorkspaceContentNavigation({ sessions, records, files, section }: Record<ContentNavigationTab, ReactNode> & Pick<WorkspaceOverviewSidebarProps, "section">) {
  const [selected, setSelected] = useState<ContentNavigationTab>(() => section ? section === "files" ? "files" : "records" : "sessions");
  const [visited, setVisited] = useState<Set<ContentNavigationTab>>(() => new Set([section ? section === "files" ? "files" : "records" : "sessions"]));
  const id = useId();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const panels = { sessions, records, files };
  const tabs = section ? CONTENT_TABS.filter(tab => tab.id !== "sessions") : CONTENT_TABS;
  useEffect(() => {
    if (section) select(section === "files" ? "files" : "records");
  }, [section]);
  function select(tab: ContentNavigationTab) {
    setSelected(tab);
    setVisited(previous => previous.has(tab) ? previous : new Set([...previous, tab]));
  }
  return <div className="workspace-navigation__content">
    {section ? <SidebarTabs appearance="directory" ariaLabel="工作区内容导航" value={selected} onValueChange={select} options={tabs.map(tab => ({ value: tab.id, label: tab.label, id: `${id}-tab-${tab.id}`, controls: `${id}-panel-${tab.id}` }))} /> : <>
    <div role="tablist" aria-label="工作区内容导航" className="workspace-navigation__tabs">
      {tabs.map((tab, index) => <LayoutButton variant="layout" size="layout" key={tab.id} type="button" role="tab" id={`${id}-tab-${tab.id}`}
        ref={element => { buttons.current[index] = element; }}
        aria-selected={selected === tab.id} aria-controls={`${id}-panel-${tab.id}`} tabIndex={selected === tab.id ? 0 : -1}
        onClick={() => select(tab.id)} onKeyDown={event => {
          const next = getRovingTabTargetIndex({ key: event.key, currentIndex: index, itemCount: tabs.length });
          if (next !== null) { event.preventDefault(); select(tabs[next].id); buttons.current[next]?.focus(); }
        }}>{tab.label}</LayoutButton>)}
    </div>
    </>}
    {CONTENT_TABS.map(tab => <div key={tab.id} id={`${id}-panel-${tab.id}`} role="tabpanel" aria-labelledby={`${id}-tab-${tab.id}`}
      className={`workspace-navigation__panel${tab.id === "files" ? " project-navigation__files" : ""}`}
      hidden={selected !== tab.id || (!!section && tab.id === "sessions")} inert={selected !== tab.id}>
      {visited.has(tab.id) ? panels[tab.id] : null}
    </div>)}
  </div>;
}
