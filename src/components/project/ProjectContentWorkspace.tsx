import { Button as RetryButton } from "../../ui/components";
import { rememberVisit } from "../../state/layout-recents";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import type { ContentScope, ContentTab } from "../../lib/project-content-layout";
import { getContentLayout } from "../../lib/project-content-layout";
import { parseRecordFocusRoute } from "../../lib/record-focus-route";
import { projectPath, recordPath, workspacePath } from "../../lib/formatters";
import { projectRecordSaveKey, workspaceRecordSaveKey } from "../../lib/record-save-coordinator";
import { useRecordSaveCoordinator } from "../../lib/record-save-runtime";
import { queryKeys } from "../../lib/queryKeys";
import { useDshSessionTitles } from "../../lib/dsh-host-events";
import type { ProjectPageData, WorkspacePageData } from "../../lib/types";
import type { AgentSourceRef, AgentWorkspaceBinding } from "../../lib/agent-types";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { openProjectContent } from "../../services/projectContentApi";
import { useProjectContentStore } from "../../state/project-content-store";
import { ProjectContentLayoutView, type ContentPageProps } from "./ProjectContentLayoutView";
import { completeContentOwnerMove, releaseContentOwnerMove, registerProjectContentCloseGuard, type ContentOwnerMoveRelease, type MovingContentObject } from "../../lib/project-content-lifecycle";
import { subscribeContentOwnerMoveEvents } from "../../lib/content-owner-move-events";

const WorkspaceRecordPage = lazy(() => import("../workspace/WorkspaceRecordFocusPage").then(module => ({ default: module.WorkspaceRecordFocusPage })));
const RecordPage = lazy(() => import("./ProjectNoteFocusPage").then(module => ({ default: module.ProjectNoteFocusPage })));
const FilePage = lazy(() => import("../document/ProjectFileContent").then(module => ({ default: module.ProjectFileContent })));
const HistoryPage = lazy(() => import("../agent/ConversationHistoryPage").then(module => ({ default: module.ConversationHistoryPage })));
const SessionPage = lazy(() => import("../agent/ProjectSessionContent").then(module => ({ default: module.ProjectSessionContent })));
const FileIdentityActions = lazy(() => import("../document/ProjectFileIdentityActions").then(module => ({ default: module.ProjectFileIdentityActions })));
const FileSessionReference = lazy(() => import("../document/ProjectFileSessionReference").then(module => ({ default: module.ProjectFileSessionReference })));

function contentHomeRoute(projectId: number | null) { return projectId === null ? workspacePath() : projectPath(projectId); }
function contentRecordSaveKey(projectId: number | null, recordId: number) {
  return projectId === null ? workspaceRecordSaveKey(recordId) : projectRecordSaveKey(projectId, recordId);
}
export function contentTabRoute(projectId: number | null, tab: ContentTab) {
  return tab.object.kind === "record"
    ? `${projectId === null ? `/workspace/records/${tab.object.id}` : recordPath(projectId, Number(tab.object.id))}${tab.view.sourceQuery ? `?${tab.view.sourceQuery}` : ""}`
    : `${contentHomeRoute(projectId)}?content=${encodeURIComponent(tab.id)}`;
}

export const projectContentTabRoute = contentTabRoute;

function Page({ tab, visible, focused, registerCloseGuard, requestClose, workspaceRoot, projectId, scope, onBack }: ContentPageProps & {
  workspaceRoot: string; projectId: number | null; scope: ContentScope; onBack: () => void;
}) {
  const [visited, setVisited] = useState(visible);
  const [fileSource, setFileSource] = useState<AgentSourceRef | null>(null);
  useEffect(() => { if (visible) setVisited(true); }, [visible]);
  const params = useMemo(() => new URLSearchParams(tab.view.sourceQuery), [tab.view.sourceQuery]);
  if (!visible && !visited) return null;
  return <Suspense fallback={<p role="status" className="p-5 text-sm text-text-muted">正在打开{tab.object.kind === "record" ? "记录" : tab.object.kind === "file" ? "文件" : "会话"}…</p>}>
    {tab.object.kind === "record" ? projectId === null ? <WorkspaceRecordPage recordIdOverride={Number(tab.object.id)} visible={visible} focused={focused} embedded
      searchParamsOverride={params} onBack={onBack} registerCloseGuard={registerCloseGuard} /> : <RecordPage projectIdOverride={projectId} recordIdOverride={Number(tab.object.id)} visible={visible} focused={focused} embedded
      searchParamsOverride={params} onBack={onBack} registerCloseGuard={registerCloseGuard} />
      : tab.object.kind === "file" ? <div className="project-content__file-page"><FilePage workspaceRoot={workspaceRoot} projectId={projectId} fileId={Number(tab.object.id)} fileName={tab.object.title} versionNumber={tab.view.versionNumber}
        line={tab.view.line} page={tab.view.page} sourceLocator={tab.view.sourceLocator} visible={visible} focused={focused}
        initialSourceMode={tab.view.sourceMode} requestClose={requestClose} registerCloseGuard={registerCloseGuard}
        initialView={fileSource?.fileVersion ? tab.view.fileViews?.[fileSource.fileVersion]
          ?? (tab.view.versionNumber === fileSource.fileVersion ? { scrollTop: tab.view.scrollTop, zoom: tab.view.zoom } : undefined) : undefined}
        identityRecovery={(onRecovered, file, binding) => <FileIdentityActions initialFile={file} candidateBinding={binding} workspaceRoot={workspaceRoot} projectId={projectId} fileId={Number(tab.object.id)} visible={visible} initialOpen onRecovered={onRecovered} />}
        toolbarActions={<FileSessionReference workspaceRoot={workspaceRoot} projectId={projectId} fileId={Number(tab.object.id)} versionNumber={tab.view.versionNumber} sourceRef={fileSource} visible={visible} />}
        onSourceReady={setFileSource}
        onViewChange={view => {
          const store = useProjectContentStore.getState();
          const current = getContentLayout(store, scope).tabs.find(item => item.id === tab.id);
          if (!current) return;
          const version = fileSource?.fileVersion;
          const position = view.scrollTop !== undefined || view.zoom !== undefined;
          const fileViews = position && version ? { ...current.view.fileViews,
            [version]: { ...current.view.fileViews?.[version], ...(view.scrollTop !== undefined ? { scrollTop: view.scrollTop } : {}), ...(view.zoom !== undefined ? { zoom: view.zoom } : {}) } } : undefined;
          store.updateView(scope, tab.id, { ...view, ...(fileViews ? { fileViews } : {}) });
        }} /></div>
        : tab.object.kind === "session-history" ? <HistoryPage workspaceRoot={workspaceRoot} projectId={projectId} visible={visible} focused={focused} />
        : <SessionPage workspaceRoot={workspaceRoot} projectId={projectId} sessionId={String(tab.object.id)} visible={visible} focused={focused} />}
  </Suspense>;
}

/** Shared Workspace/Project wrapper; routing opens pages with their own object context. */
export function ProjectContentWorkspace({ workspaceRoot, projectId, active, overview }: {
  workspaceRoot: string; projectId: number | null; active: boolean; overview: (visible: boolean) => ReactNode;
}) {
  const location = useLocation();
  const activeRef = useRef(active);
  activeRef.current = active;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const coordinator = useRecordSaveCoordinator();
  const bindingQuery = useQuery({ queryKey: queryKeys.projectContentBinding(workspaceRoot), queryFn: () => recordDocumentApi.bindingGet(workspaceRoot), retry: false, staleTime: Infinity });
  const binding = bindingQuery.data;
  const currentOwner = useRef({ workspaceRoot, projectId, binding });
  currentOwner.current = { workspaceRoot, projectId, binding };
  const moveEvents = useRef<{ binding: AgentWorkspaceBinding; ready: boolean } | null>(null);
  const scope = useMemo(() => binding ? { workspaceId: binding.workspaceId, projectId } : null, [binding?.workspaceId, projectId]);
  const layout = useProjectContentStore(state => scope ? getContentLayout(state, scope) : null);
  const selectedId = layout?.panes.find(pane => pane.id === layout.focusedPaneId)?.selectedTabId;
  const focusedObject = layout?.tabs.find(tab => tab.id === selectedId)?.object;
  useEffect(() => {
    if (active && scope) rememberVisit(workspaceRoot, projectId, focusedObject);
  }, [active, scope, workspaceRoot, projectId, focusedObject]);
  const sessionTitles = useDshSessionTitles(state => state.workspaceRoot === workspaceRoot ? state.byProject[String(projectId)] : undefined);
  const [openingError, setOpeningError] = useState<string | null>(null);
  const route = active ? parseRecordFocusRoute(location.pathname) : null;
  const routeRecordId = route && (projectId === null ? route.kind === "workspace" : route.kind === "project" && route.projectId === projectId) ? route.recordId : null;
  const routeKey = `${location.pathname}${location.search}`;
  const openedRoute = useRef<string | null>(null);
  const closeTab = useCallback((tabId: string) => {
    if (!scope) return;
    useProjectContentStore.getState().close(scope, tabId);
    setOpeningError(null);
    if (!activeRef.current) return;
    const next = getContentLayout(useProjectContentStore.getState(), scope);
    const selectedId = next.panes.find(item => item.id === next.focusedPaneId)?.selectedTabId;
    const selected = next.tabs.find(item => item.id === selectedId);
    navigate(selected ? projectContentTabRoute(projectId, selected) : contentHomeRoute(projectId), { replace: true });
  }, [scope, projectId, navigate]);
  const checkBinding = useCallback(async () => {
    const current = await recordDocumentApi.bindingGet(workspaceRoot);
    const owner = currentOwner.current;
    const cached = queryClient.getQueryData<AgentWorkspaceBinding>(queryKeys.projectContentBinding(workspaceRoot));
    if (!binding || current.workspaceId !== binding.workspaceId || current.generation !== binding.generation
      || cached?.workspaceId !== binding.workspaceId || cached.generation !== binding.generation
      || owner.workspaceRoot !== workspaceRoot || owner.projectId !== projectId
      || owner.binding?.workspaceId !== binding.workspaceId || owner.binding.generation !== binding.generation) throw new Error("工作区已切换，关闭已取消");
  }, [workspaceRoot, projectId, binding, queryClient]);
  useEffect(() => {
    if (!binding) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    const session = { binding, ready: false };
    moveEvents.current = session;
    const accepts = (event: ContentOwnerMoveRelease) => !disposed
      && event.binding.workspaceId === binding.workspaceId && event.binding.generation === binding.generation
      && event.source.workspaceId === binding.workspaceId
      && (event.source.scope.kind === "project" ? event.source.scope.projectId : null) === projectId;
    void subscribeContentOwnerMoveEvents({
      moved: event => { if (accepts(event)) void completeContentOwnerMove(event).catch(failure => { if (!disposed) setOpeningError(String(failure)); }); },
      released: event => { if (accepts(event)) releaseContentOwnerMove(event); },
    }).then(dispose => { if (disposed) dispose(); else { stop = dispose; session.ready = true; } })
      .catch(failure => { if (!disposed) setOpeningError(String(failure)); });
    return () => { disposed = true; session.ready = false; stop?.(); };
  }, [workspaceRoot, binding?.workspaceId, binding?.generation, projectId]);
  const registerLeaveGuard = useCallback((prepare: (object?: MovingContentObject) => Promise<void>, lockObject: (object: MovingContentObject) => () => void, moved: (object: MovingContentObject, nativeSessionsClosed: boolean) => void) => registerProjectContentCloseGuard({ workspaceRoot, projectId, binding,
    moveEventsReady: () => !!binding && moveEvents.current?.ready === true
      && moveEvents.current.binding.workspaceId === binding.workspaceId && moveEvents.current.binding.generation === binding.generation,
    isCurrent: () => currentOwner.current.workspaceRoot === workspaceRoot && currentOwner.current.projectId === projectId
      && currentOwner.current.binding?.workspaceId === binding?.workspaceId && currentOwner.current.binding?.generation === binding?.generation,
    viewIdentity: object => scope ? getContentLayout(useProjectContentStore.getState(), scope).tabs
      .find(tab => tab.object.kind === object.kind && tab.object.id === object.id)?.id : undefined,
    lockObject, moved,
    prepare: async object => {
      await prepare(object);
      if (!scope || !coordinator) return;
      const { flushRecordSavesForClose } = await import("../../lib/deleted-record-close");
      for (const tab of getContentLayout(useProjectContentStore.getState(), scope).tabs) {
        if (object && (tab.object.kind !== object.kind || tab.object.id !== object.id)) continue;
        if (tab.object.kind !== "record") continue;
        const recordKey = contentRecordSaveKey(projectId, Number(tab.object.id));
        if (object) await coordinator.flush(recordKey);
        else await flushRecordSavesForClose(coordinator, recordKey);
      }
    },
    closeMoved: async object => {
      await checkBinding();
      if (!scope) return;
      const tab = getContentLayout(useProjectContentStore.getState(), scope).tabs.find(item => item.object.kind === object.kind && item.object.id === object.id);
      if (tab) closeTab(tab.id);
    },
  }), [workspaceRoot, projectId, coordinator, scope, checkBinding, closeTab]);
  const onOverview = useCallback(() => {
    if (scope) useProjectContentStore.getState().selectHome(scope);
    navigate(`${contentHomeRoute(projectId)}?view=overview`);
  }, [navigate, projectId, scope]);
  useEffect(() => {
    if (!active || !scope || !layout) return;
    const params = new URLSearchParams(location.search);
    if (params.get("view") === "overview") useProjectContentStore.getState().selectHome(scope);
    const contentId = params.get("content");
    if (contentId) {
      const current = getContentLayout(useProjectContentStore.getState(), scope);
      const pane = current.panes.find(item => item.tabIds.includes(contentId));
      if (pane) useProjectContentStore.getState().select(scope, pane.id, contentId);
    }
    if (routeRecordId === null) { openedRoute.current = null; return; }
    if (openedRoute.current === routeKey) return;
    const controller = new AbortController();
    const source = new URLSearchParams();
    for (const [key, value] of params) if (key.startsWith("source")) source.set(key, value);
    setOpeningError(null);
    void openProjectContent({ workspaceRoot, projectId, object: { kind: "record", id: routeRecordId, title: "记录" },
      ...(source.size ? { view: { sourceQuery: source.toString() } } : {}), reveal: false, signal: controller.signal,
    }).then(() => {
      if (!controller.signal.aborted) openedRoute.current = routeKey;
    }).catch(reason => {
      if (controller.signal.aborted) return;
      setOpeningError(reason instanceof Error ? reason.message : String(reason));
      // Failed deep links remain visible and closeable; no substituted object is loaded.
      useProjectContentStore.getState().open(scope, { kind: "record", id: routeRecordId, title: "不可用的记录" });
      openedRoute.current = routeKey;
    });
    return () => controller.abort();
  }, [active, scope, routeRecordId, routeKey, workspaceRoot, projectId]);
  const pageData = projectId === null
    ? queryClient.getQueryData<WorkspacePageData>(queryKeys.workspacePage)
    : queryClient.getQueryData<ProjectPageData>(queryKeys.projectPage(projectId));
  const documents = pageData && ("projectDocuments" in pageData ? pageData.projectDocuments : pageData.workspaceDocuments);
  // Older saved tabs lack voice metadata; the current scope supplies their Record identity.
  const presentedLayout = useMemo(() => layout && pageData ? {
    ...layout,
    tabs: layout.tabs.map(tab => {
      const record = tab.object.kind === "record" ? pageData.records?.find(item => item.id === Number(tab.object.id)) : undefined;
      return record ? { ...tab, object: { ...tab.object, isVoice: record.isVoice === true } } : tab;
    }),
  } : layout, [layout, pageData]);
  useEffect(() => {
    if (!scope || !layout || !pageData) return;
    const state = useProjectContentStore.getState();
    for (const tab of layout.tabs) {
      const title = tab.object.kind === "record" ? pageData.records?.find(item => item.id === Number(tab.object.id))?.title?.trim()
        : tab.object.kind === "file" ? documents?.find(item => item.id === Number(tab.object.id))?.name : null;
      if (title && title !== tab.object.title) state.updateTitle(scope, tab.id, title);
    }
  }, [pageData, documents, scope, layout]);
  useEffect(() => {
    if (!scope || !sessionTitles) return;
    const state = useProjectContentStore.getState();
    // Apply new catalog facts without replaying an older snapshot over an accepted rename.
    for (const tab of getContentLayout(state, scope).tabs) {
      const title = tab.object.kind === "session" ? sessionTitles[tab.object.id] : undefined;
      if (title && title !== tab.object.title) state.updateTitle(scope, tab.id, title);
    }
  }, [sessionTitles, scope]);
  return <div className="h-full min-h-0 min-w-0">
    {bindingQuery.error ? <p role="alert" className="p-4 text-sm">无法恢复内容：{String(bindingQuery.error)}<RetryButton variant="secondary" size="sm" type="button" onClick={() => void bindingQuery.refetch()}>重试</RetryButton></p> : null}
    {scope && presentedLayout ? <div className="h-full min-h-0">
      {openingError ? <p role="alert" className="project-content__error">{openingError}<RetryButton variant="secondary" size="sm" type="button" onClick={() => setOpeningError(null)}>关闭提示</RetryButton></p> : null}
      <ProjectContentLayoutView scope={scope} layout={presentedLayout} active={active} renderOverview={overview} onOverview={onOverview} registerLeaveGuard={registerLeaveGuard}
        onSelect={(paneId, tabId) => {
          useProjectContentStore.getState().select(scope, paneId, tabId);
          const tab = presentedLayout.tabs.find(item => item.id === tabId)!;
          navigate(projectContentTabRoute(projectId, tab));
        }}
        onClose={async (tabId, guard, confirmDiscard) => {
          const tab = getContentLayout(useProjectContentStore.getState(), scope).tabs.find(item => item.id === tabId);
          if (!tab) return;
          if (guard && !confirmDiscard) await guard();
          if (tab.object.kind === "record" && coordinator) {
            const { flushRecordSavesForClose } = await import("../../lib/deleted-record-close");
            await flushRecordSavesForClose(coordinator, contentRecordSaveKey(projectId, Number(tab.object.id)));
          }
          await checkBinding();
          confirmDiscard?.();
          closeTab(tabId);
        }}
        renderPage={props => <Page {...props} workspaceRoot={workspaceRoot} projectId={projectId} scope={scope} onBack={onOverview} />} />
    </div> : null}
  </div>;
}
