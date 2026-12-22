import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, ChevronDown, FileText, History, Home, Maximize2, MessageSquare } from "lucide-react";
import { RecordIcon } from "../icons/ContentTypeIcon";
import { ActionContextMenu, Button, IconButton } from "../../ui/components";
import type { ContentPane, ProjectContentLayout } from "../../lib/project-content-layout";
import "./split-pane-header.css";

export function SplitPaneHeader({ pane, layout, onPick, onSwap, onSingle }: {
  pane: ContentPane;
  layout: ProjectContentLayout;
  onPick: (tabId: string) => void;
  onSwap: () => void;
  onSingle: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const selected = layout.tabs.find(tab => tab.id === pane.selectedTabId);
  const title = selected?.object.title ?? (pane.id === "left" ? "首页" : "选择内容");
  const KindIcon = selected?.object.kind === "session-history" ? History
    : selected?.object.kind === "session" ? MessageSquare : selected ? FileText : Home;
  return <header className="split-pane-header" data-focused={layout.focusedPaneId === pane.id}>
    <Button size="sm" variant="ghost" className="split-pane-header__picker" aria-label={`切换本栏内容：${title}`}
      aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
        trigger.current = event.currentTarget;
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu(menu ? null : { x: rect.left, y: rect.bottom });
      }}>
      {selected?.object.kind === "record" ? <RecordIcon size={14} isVoice={selected.object.isVoice} /> : <KindIcon size={14} aria-hidden="true" />}
      <span title={title}>{title}</span><ChevronDown size={13} aria-hidden="true" />
    </Button>
    {pane.id === "left" && <IconButton size="sm" aria-label="交换两栏位置" title="交换两栏位置" onClick={onSwap}><ArrowLeftRight size={14} /></IconButton>}
    <IconButton size="sm" aria-label="单独查看" title="单独查看" onClick={onSingle}><Maximize2 size={14} /></IconButton>
    {menu && createPortal(<ActionContextMenu {...menu} wide ariaLabel="所有打开标签" onClose={() => {
      setMenu(null); trigger.current?.focus();
    }} actions={[{ type: "scroll-actions", maxVisibleItems: 8, actions: layout.tabs.map(tab => ({
      key: tab.id, label: tab.object.title, selected: tab.id === pane.selectedTabId, onSelect: () => onPick(tab.id),
    })) }]} />, document.body)}
  </header>;
}
