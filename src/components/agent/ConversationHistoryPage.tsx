import { useLayoutEffect, useRef, useState } from "react";
import { SearchField } from "../../ui/components";
import { LazySidebarSessions } from "../home/LazySidebarSessions";
import "./conversation.css";

interface ConversationHistoryPageProps {
  workspaceRoot: string;
  projectId: number | null;
  visible: boolean;
  focused: boolean;
}

export function ConversationHistoryPage({ workspaceRoot, projectId, visible, focused }: ConversationHistoryPageProps) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (visible && focused) search.current?.focus();
  }, [visible, focused]);
  return <section className="conversation-history" aria-label="历史会话" hidden={!visible}>
    <header className="conversation-header"><h2>历史会话</h2></header>
    <SearchField ref={search} aria-label="查找会话" placeholder="查找会话" value={query} onChange={event => setQuery(event.target.value)} />
    <LazySidebarSessions workspaceRoot={workspaceRoot} projectId={projectId} query={query} enabled={visible} presentation="history" />
  </section>;
}
