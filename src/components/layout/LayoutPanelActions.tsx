import { useState } from "react";
import { Clock, SquareCheckBig, MessagesSquare } from "lucide-react";
import {
  sameAgentScope,
  useAgentPanelStore,
} from "../../state/agent-panel-store";
import { useUiStore } from "../../state/ui-store";
import { Dialog, SearchField, ToolbarButton } from "../../ui/components";
import { LazySidebarSessions } from "../home/LazySidebarSessions";
import "./layout-panel-actions.css";

export function LayoutPanelActions({
  workspaceRoot,
  projectId,
  todoCount,
}: {
  workspaceRoot: string;
  projectId: number | null;
  todoCount?: number;
}) {
  const binding = useAgentPanelStore((state) => state.binding);
  const open = useAgentPanelStore((state) => state.open);
  const collapsed = useUiStore((state) => state.todoRailCollapsed);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [query, setQuery] = useState("");
  const scope =
    projectId === null
      ? { kind: "workspace" as const }
      : { kind: "project" as const, projectId };
  const conversationOpen =
    open &&
    binding?.workspaceRoot === workspaceRoot &&
    sameAgentScope(binding.scope, scope);

  function toggleConversation() {
    const panel = useAgentPanelStore.getState();
    if (conversationOpen) {
      panel.closePanel();
      return;
    }
    const sameScope =
      panel.binding?.workspaceRoot === workspaceRoot &&
      sameAgentScope(panel.binding.scope, scope);
    panel.openPanel(workspaceRoot, scope);
    const next = useAgentPanelStore.getState();
    if (
      !next.open ||
      next.binding?.workspaceRoot !== workspaceRoot ||
      !sameAgentScope(next.binding.scope, scope)
    )
      return;
    if (!sameScope && next.expanded) next.toggleExpanded();
    useUiStore.getState().setTodoRailCollapsed(true);
  }

  function toggleTodo() {
    if (collapsed) useAgentPanelStore.getState().closePanel();
    useUiStore.getState().toggleTodoRailCollapsed();
  }

  return (
    <div className="layout-panel-actions" role="group" aria-label="侧栏工具">
      <ToolbarButton
        className="layout-panel-actions__button"
        aria-label="会话"
        title="会话"
        active={conversationOpen}
        aria-pressed={conversationOpen}
        data-right-sidebar-toggle
        onClick={toggleConversation}
      >
        <MessagesSquare size={16} aria-hidden="true" />
        <span>会话</span>
      </ToolbarButton>
      <ToolbarButton
        className="layout-panel-actions__button"
        aria-label="待办"
        title="待办"
        active={!collapsed && !conversationOpen}
        aria-pressed={!collapsed && !conversationOpen}
        data-right-sidebar-toggle
        data-todo-sidebar-toggle
        onClick={toggleTodo}
      >
        <SquareCheckBig size={16} aria-hidden="true" />
        <span>待办{todoCount !== undefined && <span className="layout-panel-actions__count"> {todoCount}</span>}</span>
      </ToolbarButton>
      {(conversationOpen || historyOpen) && <ToolbarButton
        aria-label="会话历史"
        title="会话历史"
        aria-haspopup="dialog"
        aria-expanded={historyOpen}
        onClick={() => setHistoryOpen(true)}
      >
        <Clock size={16} aria-hidden="true" />
      </ToolbarButton>}
      <Dialog
        open={historyOpen}
        title="会话历史"
        onClose={() => setHistoryOpen(false)}
        bodyClassName="layout-panel-history mind-modern"
      >
        <SearchField
          aria-label="查找会话"
          placeholder="查找会话"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <LazySidebarSessions
          workspaceRoot={workspaceRoot}
          projectId={projectId}
          query={query}
          enabled={historyOpen}
        />
      </Dialog>
    </div>
  );
}
