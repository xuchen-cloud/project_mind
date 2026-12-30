import { Button as LayoutButton } from "../../ui/shadcn/button";
import { Input as LayoutInput } from "../../ui/shadcn/input";
import { withWorkspaceBinding } from "../../lib/workspace-operation";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import type { DocumentTagRecord } from "../../lib/types";
import { queryKeys } from "../../lib/queryKeys";
import { projectMindApi } from "../../services/projectMindApi";
import { useFeedbackStore } from "../../state/feedback-store";
import { ActionContextMenu } from "../../ui/components";
import "../tags/entity-tags.css";

export function SidebarTagItem({ tag, projectId, selected, onSelect, appearance = "row" }: {
  tag: DocumentTagRecord;
  projectId: number | null;
  selected: boolean;
  onSelect: (id: number | null) => void;
  appearance?: "row" | "chip";
}) {
  const client = useQueryClient();
  const { pushToast } = useFeedbackStore();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(tag.label);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const rowRef = useRef<HTMLButtonElement>(null);

  async function commit(remove = false) {
    const nextLabel = label.trim().replace(/^#/, "").trim();
    if (pending.current || (!remove && !nextLabel)) return;
    if (!remove && nextLabel === tag.label) { setEditing(false); return; }
    pending.current = true;
    setBusy(true);
    try {
      if (remove) {
        await withWorkspaceBinding(client, binding => projectMindApi.projectTagDelete({ projectId, tagId: tag.id }, binding));
        if (selected) onSelect(null);
      } else {
        await withWorkspaceBinding(client, binding => projectMindApi.projectTagUpsert({ projectId, id: tag.id, label: nextLabel, colorKey: tag.colorKey }, binding));
      }
      setEditing(false);
      setMenu(null);
      await Promise.all([queryKeys.projectTags.all, ["project-page"], queryKeys.workspacePage,
        queryKeys.todoCollections.all, queryKeys.todoViews.all, ["search"]].map(queryKey => client.invalidateQueries({ queryKey })));
    } catch (error) {
      pushToast({ tone: "error", title: remove ? "删除标签失败" : "保存标签失败", detail: String(error) });
    } finally { pending.current = false; setBusy(false); }
  }

  return <>
    {editing ? <div className={appearance === "chip" ? "entity-tag-chip entity-tag-chip--input" : "home-side__item home-side__tag-edit"}>
      <span className="home-side__hash">#</span>
      <LayoutInput data-appearance="layout" aria-label="标签名称" autoFocus value={label} disabled={busy}
        onFocus={event => event.currentTarget.select()}
        onChange={event => setLabel(event.target.value)}
        onBlur={() => { if (!label.trim()) setEditing(false); else void commit(); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") { event.preventDefault(); void commit(); }
          if (event.key === "Escape") { event.preventDefault(); setEditing(false); }
        }} />
    </div> : <LayoutButton variant="layout" size="layout" ref={rowRef} type="button" className={appearance === "chip" ? "entity-tag-chip entity-tag-chip--interactive" : `home-side__item ${selected ? "is-active" : ""}`}
      aria-pressed={appearance === "chip" ? selected : undefined}
      disabled={busy} title={tag.label} onClick={() => onSelect(tag.id)}
      onKeyDown={event => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        if (busy) return;
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu({ x: rect.left + 12, y: rect.bottom + 6 });
      }}
      onContextMenu={event => {
        event.preventDefault();
        if (busy) return;
        setMenu({ x: event.clientX, y: event.clientY });
      }}>
      {appearance === "chip" ? <span>#{tag.label}</span> : <><span className="home-side__hash">#</span><span>{tag.label}</span></>}
    </LayoutButton>}
    {menu ? <ActionContextMenu {...menu} compact ariaLabel="标签操作"
      onClose={() => { setMenu(null); rowRef.current?.focus(); }} actions={[
        { label: "编辑标签", icon: Pencil, disabled: busy, onSelect: () => { setLabel(tag.label); setEditing(true); } },
        { label: "删除标签", icon: Trash2, tone: "danger", disabled: busy, onSelect: () => { void commit(true); } },
      ]} /> : null}
  </>;
}
