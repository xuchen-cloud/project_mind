import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, History, Maximize2, Minimize2, SquarePen, X } from "lucide-react";
import { useDshSessionTitles } from "../../lib/dsh-host-events";
import { MOTION_DURATION_MS } from "../../ui/motion";
import { IconButton, SearchField } from "../../ui/components";
import { LazySidebarSessions } from "../home/LazySidebarSessions";
import "./conversation.css";

type Selection = { id: string; title: string };

interface ConversationHeaderProps {
  workspaceRoot: string;
  projectId: number | null;
  session: Selection | null;
  history: boolean;
  expanded: boolean;
  newDisabled: boolean;
  switching: boolean;
  onNew: () => void;
  onToggleExpanded: () => void;
  onHistory: () => void;
  onBack: () => void;
  onClose: () => void;
  onSelect: (session: Selection) => void;
  onRemove: () => void;
  onRename: (session: Selection) => void;
}

export function ConversationHeader({
  workspaceRoot, projectId, session, history, expanded, newDisabled, switching,
  onNew, onToggleExpanded, onHistory, onBack, onClose, onSelect, onRemove, onRename,
}: ConversationHeaderProps) {
  const header = useRef<HTMLElement>(null);
  const lastWidth = useRef(0);
  useLayoutEffect(() => {
    const panel = header.current?.closest<HTMLElement>(".agent-workspace-panel");
    if (!panel) return;
    const width = panel.offsetWidth;
    const before = lastWidth.current;
    lastWidth.current = width;
    if (!width || !before || width === before || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const animation = panel.animate?.([{ transform: `scaleX(${before / width})` }, { transform: "none" }], {
      duration: MOTION_DURATION_MS.standard, easing: "ease-out",
    });
    return () => animation?.cancel();
  }, [history, expanded]);
  const [query, setQuery] = useState("");
  const historyButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const wasHistory = useRef(false);
  const title = useDshSessionTitles(state => session && state.workspaceRoot === workspaceRoot
    ? state.byProject[String(projectId)]?.[session.id] : null) || session?.title || "会话";
  const resize = expanded ? "收起会话" : "展开会话";
  useLayoutEffect(() => {
    if (history) search.current?.focus();
    else if (wasHistory.current) {
      setQuery("");
      historyButton.current?.focus();
    }
    wasHistory.current = history;
  }, [history]);
  return <>
    <header ref={header} className="conversation-header">
      {history && <IconButton aria-label="返回会话" title="返回会话" size="sm" onClick={onBack}><ArrowLeft size={16} /></IconButton>}
      <h2 title={history ? undefined : title}>{history ? "历史会话" : title}</h2>
      {!history && <>
        <IconButton size="sm" title="新建会话" aria-label="新建会话" disabled={newDisabled} onClick={onNew}><SquarePen size={16} /></IconButton>
        <IconButton size="sm" title="历史会话" aria-label="历史会话" ref={historyButton} disabled={switching} onClick={onHistory}><History size={16} /></IconButton>
        <IconButton size="sm" title={resize} aria-label={resize} aria-expanded={expanded} onClick={onToggleExpanded}>
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </IconButton>
      </>}
      <IconButton size="sm" title="关闭会话" aria-label="关闭会话" onClick={onClose}><X size={16} /></IconButton>
    </header>
    {history && <section className="conversation-history" aria-label="历史会话">
      <SearchField ref={search} aria-label="查找会话" placeholder="查找会话" value={query} onChange={event => setQuery(event.target.value)} />
      <LazySidebarSessions workspaceRoot={workspaceRoot} projectId={projectId} query={query} enabled
        activeSessionId={session?.id} onChooseSession={onSelect}
        onSessionRemoved={id => { if (id === session?.id) onRemove(); }}
        onSessionRenamed={(id, title) => { if (id === session?.id) onRename({ id, title }); }} />
    </section>}
  </>;
}
