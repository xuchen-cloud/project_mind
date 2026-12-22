import { History, Maximize2, Pin, PinOff, SquarePen, X } from "lucide-react";
import { useDshSessionTitles } from "../../lib/dsh-host-events";
import { useUiStore } from "../../state/ui-store";
import { IconButton } from "../../ui/components";
import "./conversation.css";

type Selection = { id: string; title: string };

interface ConversationHeaderProps {
  workspaceRoot: string;
  projectId: number | null;
  session: Selection | null;
  newDisabled: boolean;
  switching: boolean;
  onNew: () => void;
  onExpand: () => void;
  onHistory: () => void;
  onClose: () => void;
}

export function ConversationHeader({
  workspaceRoot, projectId, session, newDisabled, switching, onNew, onExpand, onHistory, onClose,
}: ConversationHeaderProps) {
  const todoRailMode = useUiStore(state => state.todoRailMode);
  const setTodoRailMode = useUiStore(state => state.setTodoRailMode);
  const title = useDshSessionTitles(state => session && state.workspaceRoot === workspaceRoot
    ? state.byProject[String(projectId)]?.[session.id] : null) || session?.title || "会话";
  return (
    <header className="conversation-header">
      <h2 title={title}>{title}</h2>
      <IconButton className="conversation-header__new" size="sm" title="新建会话" aria-label="新建会话" disabled={newDisabled} onClick={onNew}><SquarePen size={16} /></IconButton>
      <IconButton size="sm" title="历史会话" aria-label="历史会话" disabled={switching} onClick={onHistory}><History size={16} /></IconButton>
      <IconButton size="sm" title="在标签页中打开会话" aria-label="展开会话" disabled={switching || !session} onClick={onExpand}><Maximize2 size={16} /></IconButton>
      <IconButton className="conversation-header__pin" size="sm"
        title={todoRailMode === "pinned" ? "取消固定，悬浮显示" : "固定右侧栏"}
        aria-label={todoRailMode === "pinned" ? "取消固定右侧栏" : "固定右侧栏"}
        aria-pressed={todoRailMode === "pinned"}
        onClick={() => setTodoRailMode(todoRailMode === "pinned" ? "floating" : "pinned")}>
        {todoRailMode === "pinned" ? <PinOff size={16} /> : <Pin size={16} />}
      </IconButton>
      <IconButton size="sm" title="关闭会话" aria-label="关闭会话" onClick={onClose}><X size={16} /></IconButton>
    </header>
  );
}
