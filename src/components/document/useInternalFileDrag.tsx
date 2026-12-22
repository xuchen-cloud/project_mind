import { useEffect, useRef, useState, type RefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./internal-file-drag.css";
type Source = { documentId: number; sourceRelative: string; expectedVersionNumber: number };
function visible(element: HTMLElement) {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (node.hidden || node.inert || node.hasAttribute("inert") || node.getAttribute("aria-hidden") === "true" || style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}
export function useInternalFileDrag({ elementRef, scopeKey, projectId, onMove }: {
  elementRef: RefObject<HTMLElement | null>; scopeKey: string; projectId: number | null;
  onMove: (sources: Source[], parentRelative: string | null) => void;
}): ReactNode {
  const [hint, setHint] = useState("");
  const callback = useRef(onMove); callback.current = onMove;
  const swallow = useRef(false);
  // The sidebar root ref is attached after its children commit.
  useEffect(() => {
    const root = elementRef.current; if (!root) return;
    let gesture: { pointerId: number; x: number; y: number; sources: Source[]; rows: HTMLElement[]; active: boolean; target: HTMLElement | null } | null = null;
    const reset = () => { gesture = null; root.removeAttribute("data-internal-file-dragging"); root.querySelectorAll("[data-internal-file-over]").forEach(node => node.removeAttribute("data-internal-file-over")); setHint(""); };
    const targetAt = (event: PointerEvent) => {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const node = hit?.closest<HTMLElement>("[data-file-internal-target], [data-file-internal-choose]");
      return node && node.isConnected && root.contains(node) && visible(node) && !node.closest("[data-file-drop-move]") ? node : null;
    };
    const read = (row: HTMLElement): Source | null => {
      if (!visible(row) || row.dataset.fileSelectionKind !== "file" || !row.dataset.fileDropTarget || !row.dataset.fileSelectionPath || row.querySelector("input, textarea, [contenteditable=true]")) return null;
      const data = JSON.parse(row.dataset.fileDropTarget);
      return data.projectId === projectId && Number.isSafeInteger(data.documentId) && data.expectedVersionNumber > 0
        ? { documentId: data.documentId, sourceRelative: row.dataset.fileSelectionPath, expectedVersionNumber: data.expectedVersionNumber } : null;
    };
    const down = (event: PointerEvent) => {
      swallow.current = false; reset();
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.detail > 1 || event.pointerType === "touch") return;
      const element = event.target as Element;
      if (element.closest("input, textarea, select, a, [contenteditable=true], [data-document-interactive], [data-file-drop-update], [data-file-internal-target], [data-file-internal-choose]")) return;
      const row = element.closest<HTMLElement>("[data-file-selection-key]");
      if (!row || !root.contains(row) || element.closest("button") && element.closest("button") !== row) return;
      const rows = row.getAttribute("aria-pressed") === "true" || row.dataset.selected === "true"
        ? Array.from(root.querySelectorAll<HTMLElement>('[data-file-selection-key][aria-pressed="true"], [data-file-selection-key][data-selected="true"]')).filter(visible) : [row];
      const sources = rows.map(read); if (!sources.length || sources.some(source => !source)) return;
      gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, sources: sources as Source[], rows, active: false, target: null };
    };
    const move = (event: PointerEvent) => {
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (!gesture.active && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 8) return;
      gesture.active = true; swallow.current = true; event.preventDefault(); event.stopPropagation();
      root.setAttribute("data-internal-file-dragging", "");
      const target = targetAt(event);
      gesture.target?.removeAttribute("data-internal-file-over"); gesture.target = target;
      target?.setAttribute("data-internal-file-over", "");
      setHint(target ? `移动 ${gesture.sources.length} 个文件到 ${target.hasAttribute("data-file-internal-choose") ? "所选目录（松手后选择）" : target.dataset.fileInternalTarget || "根目录"}` : `移动 ${gesture.sources.length} 个文件，请选择明确的目录落点`);
    };
    const up = (event: PointerEvent) => {
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (mutations.takeRecords().length) { reset(); return; }
      const snapshot = gesture;
      const target = snapshot.active ? targetAt(event) : null;
      const accepted = target && target === snapshot.target && snapshot.rows.every((row, index) => root.contains(row) && JSON.stringify(read(row)) === JSON.stringify(snapshot.sources[index]));
      const parent = target?.hasAttribute("data-file-internal-choose") ? null : target?.dataset.fileInternalTarget;
      reset();
      if (accepted && parent !== undefined) { event.preventDefault(); event.stopPropagation(); callback.current(snapshot.sources, parent); }
    };
    const outsideDown = (event: PointerEvent) => { if (!root.contains(event.target as Node)) { swallow.current = false; reset(); } };
    const click = (event: MouseEvent) => { if (swallow.current && root.contains(event.target as Node) && !(event.target as Element).closest("[data-file-drop-block] :is(button, input)")) { event.preventDefault(); event.stopImmediatePropagation(); } };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") reset(); else swallow.current = false; };
    const blur = () => reset();
    const resize = new ResizeObserver(reset); resize.observe(root);
    const mutations = new MutationObserver(() => { if (gesture?.active) reset(); });
    mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "inert", "data-file-drop-target"] });
    document.addEventListener("pointerdown", outsideDown, true);
    root.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, true); document.addEventListener("pointerup", up, true); document.addEventListener("pointercancel", blur, true);
    document.addEventListener("click", click, true); document.addEventListener("dblclick", click, true); document.addEventListener("keydown", escape, true);
    document.addEventListener("visibilitychange", blur);
    document.addEventListener("scroll", blur, true); window.addEventListener("resize", blur); window.addEventListener("blur", blur);
    return () => {
      reset(); resize.disconnect(); mutations.disconnect(); document.removeEventListener("pointerdown", outsideDown, true); root.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move, true); document.removeEventListener("pointerup", up, true); document.removeEventListener("pointercancel", blur, true);
      document.removeEventListener("click", click, true); document.removeEventListener("dblclick", click, true); document.removeEventListener("keydown", escape, true);
      document.removeEventListener("visibilitychange", blur);
      document.removeEventListener("scroll", blur, true); window.removeEventListener("resize", blur); window.removeEventListener("blur", blur);
    };
  }, [elementRef, scopeKey, projectId]);
  return hint ? createPortal(<div className="internal-file-drag__hint" role="status">{hint}</div>, document.body) : null;
}
