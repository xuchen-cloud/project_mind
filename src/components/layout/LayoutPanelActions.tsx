import { SquareCheckBig, MessagesSquare } from "lucide-react";
import {
  sameAgentScope,
  useAgentPanelStore,
} from "../../state/agent-panel-store";
import { useUiStore } from "../../state/ui-store";
import { ToolbarButton } from "../../ui/components";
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
    panel.openPanel(workspaceRoot, scope);
    const next = useAgentPanelStore.getState();
    if (
      !next.open ||
      next.binding?.workspaceRoot !== workspaceRoot ||
      !sameAgentScope(next.binding.scope, scope)
    )
      return;
    if (next.expanded) next.toggleExpanded();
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
        data-conversation-toggle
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
    </div>
  );
}
