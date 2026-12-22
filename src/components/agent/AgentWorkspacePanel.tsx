import { lazy, Suspense, useEffect, useRef } from "react";
import { useModernLayout } from "../../state/layout-mode";
import { canDiscussObject, useAgentPanelStore } from "../../state/agent-panel-store";
import type { ContentObject } from "../../lib/project-content-layout";
import { openProjectContent } from "../../services/projectContentApi";
import { useFeedbackStore } from "../../state/feedback-store";

const DshAssistantPanel = lazy(() => import("./DshAssistantPanel").then(module => ({ default: module.DshAssistantPanel })));

export function AgentWorkspacePanel({ workspaceRoot, currentProjectId }: { workspaceRoot?: string; workspaceName?: string; currentProjectId: number | null }) {
  const modern = useModernLayout();
  const { binding, open, expanded, discussionTarget, closePanel, toggleExpanded, clearWorkspace, openPanel, clearDiscussionTarget } = useAgentPanelStore();
  const current = !!binding && binding.workspaceRoot === workspaceRoot;
  const sessionOpen = useRef<AbortController | null>(null);
  useEffect(() => () => { sessionOpen.current?.abort(); }, [workspaceRoot, currentProjectId, open, modern]);
  useEffect(() => { if (binding && !current) clearWorkspace(); }, [binding, current, clearWorkspace]);
  useEffect(() => {
    if (!binding || !current) return;
    if (open && (binding.scope.kind === "project" ? binding.scope.projectId : null) !== currentProjectId) {
      openPanel(binding.workspaceRoot, currentProjectId === null ? { kind: "workspace" } : { kind: "project", projectId: currentProjectId });
    }
    const scope = currentProjectId === null ? { kind: "workspace" as const } : { kind: "project" as const, projectId: currentProjectId };
    if (discussionTarget && !canDiscussObject(scope, discussionTarget.object.scope)) clearDiscussionTarget();
  }, [binding, current, open, currentProjectId, discussionTarget, openPanel, clearDiscussionTarget]);
  if (!binding || !current) return null;
  const projectId = binding.scope.kind === "project" ? binding.scope.projectId : null;
  const visible = open && projectId === currentProjectId;
  function openTab(object: ContentObject) {
    if (!binding) return;
    sessionOpen.current?.abort();
    const controller = new AbortController();
    sessionOpen.current = controller;
    void openProjectContent({ workspaceRoot: binding.workspaceRoot, projectId, object, signal: controller.signal })
      .then(() => { if (!controller.signal.aborted) closePanel(); }, reason => {
        if (!controller.signal.aborted) useFeedbackStore.getState().pushToast({ tone: "error", title: "无法打开会话", detail: String(reason) });
      });
  }
  const panel = <Suspense fallback={<p role="status">正在加载 对话助手…</p>}>
    <DshAssistantPanel modern={modern} key={`${binding.workspaceRoot}:${projectId}:${modern}`} projectId={projectId} open={visible} expanded={expanded} workspaceRoot={workspaceRoot}
      onToggleExpanded={toggleExpanded} onClose={closePanel} onOpenTab={modern ? openTab : undefined}
      onOpenSession={modern ? undefined : (id, title) => openTab({ kind: "session", id, title })} />
    </Suspense>;
  return modern ? panel : <aside className="agent-workspace-panel" hidden={!visible} aria-label="对话助手">{panel}</aside>;
}
