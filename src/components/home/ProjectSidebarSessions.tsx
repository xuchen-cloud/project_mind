import { Button as LayoutButton } from "../../ui/shadcn/button";
import { Input as LayoutInput } from "../../ui/shadcn/input";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { Archive, Clock, GitFork, LoaderCircle, Pencil, Pin, PinOff, Plus, Trash2 } from "lucide-react";
import { useUiStore } from "../../state/ui-store";
import { getErrorMessage } from "../../lib/errors";
import { refreshSessionSummaries, sessionSummariesBindingOptions, sessionSummariesQueryOptions } from "../../lib/session-summaries";
import { dshAssistantApi, type DshSessionSummary } from "../../services/dshAssistantApi";
import { manageProjectSession, openProjectContent, type ProjectSessionAction } from "../../services/projectContentApi";
import { dshProjectRunKey, useAgentPanelStore } from "../../state/agent-panel-store";
import { AiChatIcon } from "../icons/ContentTypeIcon";
import { HomeSidebarList } from "./HomeSidebarList";
import { ListPinIndicator, ActionContextMenu, Button, Dialog } from "../../ui/components";

export interface ProjectSidebarSessionsProps {
  workspaceRoot: string;
  projectId: number | null;
  query: string;
  enabled: boolean;
  presentation?: "sidebar" | "history";
  activeSessionId?: string | null;
}

type Session = DshSessionSummary;

export function ProjectSidebarSessions(props: ProjectSidebarSessionsProps) {
  // Remount the async owner at scope/visibility boundaries; known names live in the scoped query cache.
  return <ScopedSessions key={JSON.stringify([props.workspaceRoot, props.projectId, props.enabled])} {...props} />;
}

function ScopedSessions({ presentation = "sidebar", workspaceRoot, projectId, query, enabled, activeSessionId }: ProjectSidebarSessionsProps) {
  const queryClient = useQueryClient();
  const binding = useQuery({ ...sessionSummariesBindingOptions(workspaceRoot), enabled });
  const summaries = useQuery({
    ...sessionSummariesQueryOptions(binding.data ?? { workspaceId: "", generation: "" }, projectId),
    enabled: enabled && !!binding.data,
    // The standalone history page is unmounted while the user creates or edits conversations.
    ...(presentation === "history" ? { refetchOnMount: "always" as const } : {}),
  });
  const sessions = summaries.data?.items ?? [];
  const loading = enabled && (binding.isPending || summaries.isFetching);
  const [opening, setOpening] = useState(false);
  const [busyLabel, setBusyLabel] = useState("正在打开会话");
  const [menu, setMenu] = useState<{ sessionId: string; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<{ session: Session; title: string } | null>(null);
  const [deleting, setDeleting] = useState<Session | null>(null);
  const [error, setError] = useState<{ message: string; retry: () => void } | null>(null);
  const action = useRef<AbortController | null>(null);
  const active = useRef(false);
  const scopeLabel = projectId === null ? "工作区" : "项目";
  const scopeKey = dshProjectRunKey(workspaceRoot, projectId);
  const sessionRuns = useAgentPanelStore(state => state.sessionsByProject[scopeKey]);
  const latestSessions = useRef({ sessions, sessionRuns });
  latestSessions.current = { sessions, sessionRuns };
  const menuSession = menu ? sessions.find(session => session.id === menu.sessionId) : null;
  const deletingSession = deleting ? sessions.find(session => session.id === deleting.id) : null;
  const isRunning = (session: Session) => sessionRuns ? !!sessionRuns[session.id] : !!session.running;

  useEffect(() => {
    if (menu && !menuSession) setMenu(null);
    if (deleting && !deletingSession) setDeleting(null);
  }, [menu, menuSession, deleting, deletingSession]);


  useLayoutEffect(() => {
    active.current = enabled;
    return () => {
      active.current = false;
      action.current?.abort();
    };
  }, [enabled]);

  async function load() {
    if (!active.current) return;
    const currentBinding = binding.data ?? (await binding.refetch()).data;
    if (!active.current || !currentBinding) return;
    // Cancel an older snapshot before mutation reconciliation, then share the
    // replacement with every consumer of this generation and scope.
    await refreshSessionSummaries(queryClient, currentBinding, projectId);
  }

  async function open(session: Pick<Session, "id" | "title"> | null) {
    if (!active.current || action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setOpening(true);
    setBusyLabel("正在打开会话");
    setError(null);
    let target = session;
    try {
      const id = await dshAssistantApi.selectSession(session?.id ?? null, projectId);
      if (controller.signal.aborted) return;
      target = { id, title: session?.title || "新会话" };
      await openProjectContent({ workspaceRoot, projectId, object: { kind: "session", ...target }, signal: controller.signal });
      if (!controller.signal.aborted && !session) void load();
    } catch (reason) {
      // If creation succeeded but opening failed, retry the created session, never create a duplicate.
      if (!controller.signal.aborted) setError({ message: getErrorMessage(reason, "打开项目会话失败"), retry: () => { void open(target); } });
    } finally {
      if (!controller.signal.aborted) {
        action.current = null;
        setOpening(false);
      }
    }
  }

  async function manage(session: Session, change: ProjectSessionAction) {
    if (!active.current || action.current) return;
    const current = latestSessions.current.sessions.find(item => item.id === session.id);
    if (!current) {
      setError({ message: "会话已移除", retry: () => { void load(); } });
      return;
    }
    const runs = latestSessions.current.sessionRuns;
    if ((change.kind === "archive" || change.kind === "delete") && (runs ? !!runs[current.id] : current.running)) return;
    session = current;
    const controller = new AbortController();
    action.current = controller;
    setOpening(true);
    setBusyLabel("正在处理会话");
    setMenu(null);
    setEditing(null);
    setDeleting(null);
    setError(null);
    let forked: Pick<Session, "id" | "title"> | null = null;
    try {
      const id = await manageProjectSession({ workspaceRoot, projectId, sessionId: session.id, action: change, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (change.kind === "fork" && id) {
        forked = { id, title: session.title };
        await openProjectContent({ workspaceRoot, projectId, object: { kind: "session", ...forked }, signal: controller.signal });
      }
      if (!controller.signal.aborted) void load();
    } catch (reason) {
      if (!controller.signal.aborted) {
        const created = forked;
        setError({ message: getErrorMessage(reason, "会话操作失败"), retry: () => { if (created) void open(created); else void manage(session, change); } });
      }
    } finally {
      if (!controller.signal.aborted) {
        action.current = null;
        setOpening(false);
      }
    }
  }

  useEffect(() => {
    if (!enabled) return;
    const refresh = () => { void load(); };
    const focus = () => {
      if (binding.data) void queryClient.fetchQuery(sessionSummariesQueryOptions(binding.data, projectId)).catch(() => {});
      else void binding.refetch();
    };
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ projectId: number | null }>).detail.projectId === projectId) refresh();
    };
    window.addEventListener("mind:dsh-sessions-changed", changed);
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("mind:dsh-sessions-changed", changed);
      window.removeEventListener("focus", focus);
    };
  }, [workspaceRoot, projectId, enabled, binding.data, queryClient]);

  const readError = binding.error ?? summaries.error;
  const displayedError = error ?? (readError ? { message: getErrorMessage(readError, "读取项目会话失败"), retry: () => { void load(); } } : null);
  const needle = query.trim().toLocaleLowerCase();
  const visible = sessions.filter(session => session.title.toLocaleLowerCase().includes(needle));
  return <section className="project-navigation__section" aria-label={`${scopeLabel}会话`}>
    <div className="home-side__heading">{presentation === "history" ? null : <span>会话</span>}<div className="home-side__heading-actions">
      {loading || opening ? <span role="status" aria-label={opening ? busyLabel : "正在读取项目会话"} className="inline-flex"><LoaderCircle size={14} className="spin" aria-hidden="true" /></span> : null}
      {projectId === null ? <LayoutButton variant="layout" size="layout" type="button" aria-label="定时任务" title="定时任务" onClick={() => useUiStore.getState().openSettings("scheduled-tasks")}><Clock size={15} /></LayoutButton> : null}
      <LayoutButton variant="layout" size="layout" type="button" aria-label="新增会话" title="新增会话" disabled={!enabled || opening} onClick={() => { void open(null); }}><Plus size={16} /></LayoutButton>
    </div></div>
    <HomeSidebarList label={`${scopeLabel}会话列表`} searchKey={query}>
      {displayedError ? <div role="alert" className="home-side__empty"><p>{displayedError.message}</p><LayoutButton variant="layout" size="layout" type="button" disabled={loading || opening} onClick={displayedError.retry}>重试</LayoutButton></div> : null}
      {visible.map(session => editing?.session.id === session.id ? <LayoutInput data-appearance="layout" key={session.id} autoFocus aria-label="重命名会话" className="home-side__rename"
        value={editing.title} onChange={event => setEditing({ ...editing, title: event.target.value })}
        onBlur={() => { const title = editing.title.trim(); if (title && title !== session.title) void manage(session, { kind: "rename", title }); else setEditing(null); }}
        onKeyDown={event => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; if (event.key === "Escape") { event.preventDefault(); setEditing(null); } else if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} /> : <LayoutButton variant="layout" size="layout" key={session.id} type="button" className={`home-side__item ${session.id === activeSessionId ? "is-active" : ""}`} aria-current={session.id === activeSessionId ? "true" : undefined} title={session.title || "新会话"}
        disabled={opening} onClick={() => { void open(session); }}
        onContextMenu={event => { event.preventDefault(); if (!opening) { event.currentTarget.focus({ preventScroll: true }); setMenu({ sessionId: session.id, x: event.clientX, y: event.clientY }); } }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || opening || !(event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))) return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ sessionId: session.id, x: rect.left + 12, y: rect.top + rect.height / 2 });
        }}>
        {presentation === "history" ? null : <AiChatIcon size={12} />}<span className="min-w-0 flex-1 truncate">{session.title || "新会话"}</span>
        {isRunning(session) ? <LoaderCircle size={14} role="status" aria-label="运行中" aria-hidden={false} className="home-side__running shrink-0 spin" /> : null}
        {session.pinned ? <ListPinIndicator /> : null}
      </LayoutButton>)}
      {enabled && !loading && !displayedError && !visible.length ? <p className="home-side__empty">{needle ? "没有匹配的会话" : "暂无会话"}</p> : null}
    </HomeSidebarList>
    {menu && menuSession ? createPortal(<ActionContextMenu x={menu.x} y={menu.y} ariaLabel="会话操作" onClose={() => setMenu(null)} actions={[
      { label: menuSession.pinned ? "取消置顶" : "置顶", icon: menuSession.pinned ? PinOff : Pin, onSelect: () => void manage(menuSession, { kind: menuSession.pinned ? "unpin" : "pin" }) },
      { label: "重命名", icon: Pencil, onSelect: () => setEditing({ session: menuSession, title: menuSession.title }) },
      { label: "分叉会话", icon: GitFork, onSelect: () => void manage(menuSession, { kind: "fork", childSessionId: `session-${crypto.randomUUID()}` }) },
      ...(isRunning(menuSession) ? [{ type: "section-label" as const, label: "运行中，暂不可归档或删除" }] : []),
      { label: "归档", icon: Archive, disabled: isRunning(menuSession), onSelect: () => void manage(menuSession, { kind: "archive" }) },
      { label: "删除", icon: Trash2, tone: "danger", disabled: isRunning(menuSession), onSelect: () => setDeleting(menuSession) },
    ]} />, document.body) : null}
    <Dialog open={!!deletingSession} title="删除会话" onClose={() => setDeleting(null)} footer={<>
      <Button onClick={() => setDeleting(null)}>取消</Button><Button variant="danger" disabled={!deletingSession || isRunning(deletingSession)} onClick={() => { if (deletingSession) void manage(deletingSession, { kind: "delete" }); }}>删除</Button>
    </>}>{deletingSession ? <><p>删除“{deletingSession.title || "新会话"}”？会话将从当前范围移除，历史文件保留。</p>{isRunning(deletingSession) ? <p className="text-caption text-text-muted">运行中，暂不可删除</p> : null}</> : null}</Dialog>
  </section>;
}
