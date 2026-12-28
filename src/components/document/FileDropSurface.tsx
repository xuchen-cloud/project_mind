import { Button as ChromeButton } from "../../ui/shadcn/button";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { FileDropResults } from "./FileDropResults";
import { useFileDropReports } from "./useFileDropReports";
import { useFileDropTarget } from "../../hooks/useFileDropTarget";
import { useWindowFileDrop } from "../../hooks/useWindowFileDrop";
import { extractDroppedFilePaths } from "../../lib/document-drop";
import { planFileDrop } from "../../lib/file-drop-plan";
import { getErrorMessage } from "../../lib/errors";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { FileDropPreview } from "./FileDropPreview";
import { InternalMoveDialog, type MoveSelection } from "./InternalMoveDialog";
import { FileDestinationPicker } from "./FileDestinationPicker";
import { useInternalFileDrag } from "./useInternalFileDrag";
import { useDropPreview } from "./useDropPreview";
import { useFeedbackStore } from "../../state/feedback-store";

import "./file-drop.css";

export interface FileDropRow {
  id: number; name: string; documentId: number; projectId: number | null;
  managedPath: string; expectedVersionNumber: number;
}
export interface FileDropSurfaceProps {
  workspaceRoot?: string; fileRootPath?: string; projectId: number | null;
  binding?: AgentWorkspaceBinding;
  elementRef: RefObject<HTMLElement | null>;
}
const editors = '.rich-editor, .office-file-content, .markdown-file-content, .cm-editor, [contenteditable="true"], [data-content-object^="record:"]';
const blocked = '[role="dialog"], [role="menu"], [aria-modal="true"], .context-menu__panel';
function visible(element: HTMLElement) {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || node.inert || node.hasAttribute("inert") || node.getAttribute("aria-hidden") === "true"
      || getComputedStyle(node).display === "none" || getComputedStyle(node).visibility === "hidden") return false;
  }
  return document.visibilityState !== "hidden";
}

/** DOM and native drags share one policy and one CSS-pixel hit test. */
export function FileDropSurface({ workspaceRoot, fileRootPath, projectId, elementRef, binding: navigationBinding }: FileDropSurfaceProps) {
  const results = useFileDropReports(workspaceRoot, fileRootPath, projectId, navigationBinding);
  const { pushToast } = useFeedbackStore();
  const scopeKey = JSON.stringify([workspaceRoot, fileRootPath, projectId, navigationBinding?.workspaceId, navigationBinding?.generation]);
  const target = useFileDropTarget<FileDropRow>({ enabled: true, scopeKey });
  const directory = useFileDropTarget<{ id: string }>({ enabled: true, scopeKey });
  const externalMove = useFileDropTarget<{id:string}>({ enabled:true, scopeKey });
  const [moving, setMoving] = useState<MoveSelection>();
  const [choosing, setChoosing] = useState(false);
  const dragHint = useInternalFileDrag({elementRef,scopeKey,projectId,onMove:(sources,parent)=>{
    if (workspaceRoot) setMoving({sources,parent});
    else pushToast({tone:"error",title:"工作区尚未就绪，请稍后重新拖动。"});
  }});
  const review = useDropPreview(scopeKey, workspaceRoot, projectId, navigationBinding, results.run);
  const destination = (parent?: string) => [fileRootPath ?? (projectId === null ? "工作区" : "项目"), parent].filter(Boolean).join("/");
  const [active, setActive] = useState(false);
  const hoveredRow = useRef<HTMLElement | null>(null);
  const copyHovered = useRef(false);
  const delivered = useRef(false);
  const generation = useRef(0);
  const root = () => elementRef.current ?? null;
  const inside = (element: Element | null): element is Element => {
    const region = root();
    return element instanceof Element && !!region && region.contains(element) && visible(element instanceof HTMLElement ? element : region)
      && !element.closest(blocked) && !element.closest(editors);
  };
  const accepts = (element: Element | null): element is Element => inside(element) && !!element.closest("[data-file-drop-add]");
  const hit = (position: { x: number; y: number }) => document.elementFromPoint(position.x, position.y);
  const clear = () => {
    hoveredRow.current = null;
    copyHovered.current = false;
    target.leave();
    directory.leave();
    externalMove.leave();
    root()?.removeAttribute("data-file-dragging");
    setActive(false);
  };
  const updateRow = (element: Element) => element.closest("[data-file-drop-update]")
    ? element.closest<HTMLElement>("[data-file-drop-target]") : null;
  const folderZone = (element: Element) => element.closest<HTMLElement>("[data-file-drop-directory]");
  const blockedHit = (element: Element) => !folderZone(element) && !updateRow(element) && !!element.closest(
    "button, input, textarea, select, [role='status'], [role='alert'], [data-file-drop-block], [data-file-drop-target], [data-file-selection-key]",
  );
  const hover = (element: Element | null) => {
    if (!inside(element)) { clear(); return; }
    // Keep the footer reachable across the gap below a full list. Only the
    // explicit landing areas below can arm a drop.
    if (!element.closest("[data-file-drop-add]")) {
      hoveredRow.current = null;
      copyHovered.current = false;
      target.leave();
      directory.leave();
      externalMove.leave();
      setActive(false);
      return;
    }
    root()?.setAttribute("data-file-dragging", "");
    const row = updateRow(element);
    const folder = folderZone(element);
    const relocate = element.closest<HTMLElement>("[data-file-drop-move]");
    const zone = relocate ?? folder ?? row;
    if (zone !== hoveredRow.current) { target.leave(); directory.leave(); }
    hoveredRow.current = zone;
    externalMove.hover(relocate ? {id:"move"} : null);
    directory.hover(folder ? { id: folder.dataset.fileDropDirectory! } : null);
    copyHovered.current = !zone && !blockedHit(element);
    const baseline: FileDropRow | null = row ? JSON.parse(row.dataset.fileDropTarget!) : null;
    target.hover(baseline?.projectId === projectId ? baseline : null);
    setActive(copyHovered.current || !!zone);
  };
  const handleDrop = async (paths: string[], element: Element | null) => {
    if (!accepts(element) || blockedHit(element)) { clear(); return; }
    // Re-hit without treating the drop itself as a hover. A removed or
    // uncommitted update affordance must never fall through to creation.
    const row = updateRow(element);
    const folder = folderZone(element);
    const relocate = element.closest<HTMLElement>("[data-file-drop-move]");
    const move = externalMove.consume();
    const parent = directory.consume();
    const ready = target.consume();
    const wasCopy = copyHovered.current;
    const sameRow = (relocate ?? folder ?? row) === hoveredRow.current;
    clear();
    if (relocate ? !sameRow || !move : folder ? !sameRow || !parent || parent.id !== folder.dataset.fileDropDirectory
      : row ? !sameRow || !ready || JSON.parse(row.dataset.fileDropTarget!).id !== ready.id : !wasCopy || ready || parent || move) {
      pushToast({ tone: "error", title: "拖放目标已失效", detail: "请重新拖到复制区域或目标文件的更新区域。" });
      return;
    }
    const plan = planFileDrop(paths, ready);
    if (plan.kind === "reject") { pushToast({ tone: "error", title: "无法拖入文件", detail: plan.message }); return; }
    if (!workspaceRoot) { pushToast({ tone: "error", title: "无法拖入文件", detail: "工作区信息尚未就绪。" }); return; }
    if (plan.kind === "import") return review.check(plan.paths, parent?.id ?? "", !!move, !!move);
    const current = generation.current;
    try {
      const binding = await recordDocumentApi.bindingGet(workspaceRoot);
      if (current !== generation.current) return;
      await results.run(binding, [{ sourcePath: plan.sourcePath, target: { kind: "update", documentId: plan.target.documentId,
        projectId: plan.target.projectId, managedPath: plan.target.managedPath, expectedVersionNumber: plan.target.expectedVersionNumber } }],
        () => current === generation.current);
    } catch (error) { pushToast({ tone: "error", title: "无法开始拖入", detail: getErrorMessage(error) }); }
  };
  const native = useWindowFileDrop({
    isPositionActive: position => inside(hit(position)),
    onHoverPosition: position => position ? hover(hit(position)) : clear(),
    onDrop: (paths, position) => handleDrop(paths, position ? hit(position) : null),
  });
  // Keep event handlers current without resubscribing during a drag/hint commit.
  const handlers = useRef({ hover, clear, inside, accepts, handleDrop, native: native.nativeWindowFileDrop });
  useLayoutEffect(() => { handlers.current = { hover, clear, inside, accepts, handleDrop, native: native.nativeWindowFileDrop }; });
  useEffect(() => {
    generation.current++;
    setActive(false);
    setMoving(undefined); setChoosing(false);
    delivered.current = false;
    const fileDrag = (event: DragEvent) => !!event.dataTransfer && (Array.from(event.dataTransfer.types).some(type => type === "Files" || type === "text/uri-list") || event.dataTransfer.files.length > 0);
    const over = (event: DragEvent) => {
      const h = handlers.current;
      if (h.native || !fileDrag(event)) return;
      if (h.accepts(event.target as Element)) { event.preventDefault(); event.stopPropagation(); }
      delivered.current = false;
      h.hover(event.target as Element);
    };
    const drop = (event: DragEvent) => {
      const h = handlers.current;
      if (h.native || !fileDrag(event)) return;
      if (!h.accepts(event.target as Element)) { h.clear(); return; }
      event.preventDefault(); event.stopPropagation();
      if (delivered.current) return;
      delivered.current = true;
      void h.handleDrop(extractDroppedFilePaths(event.dataTransfer!), event.target as Element);
    };
    const leave = (event: DragEvent) => {
      const h = handlers.current;
      if (h.native || !root()?.hasAttribute("data-file-dragging")) return;
      if (!h.inside(event.relatedTarget as Element)) { h.clear(); }
      else h.hover(event.relatedTarget as Element);
    };
    const reset = () => handlers.current.clear();
    const visibility = reset;
    const scroll = (event: Event) => { if (event.target === document || root()?.contains(event.target as Node)) reset(); };
    const observer = new ResizeObserver(reset);
    const region = root();
    if (region) observer.observe(region);
    const mutations = new MutationObserver(() => {
      // DOM insertions/reordering/visibility can move a row without resizing it.
      if (hoveredRow.current) reset();
      if (region && !visible(region)) reset();
    });
    if (region) mutations.observe(region, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden", "inert", "style", "class"] });
    for (let node = region?.parentElement; node; node = node.parentElement) {
      mutations.observe(node, { attributes: true, attributeFilter: ["hidden", "inert", "style", "class", "aria-hidden"] });
    }
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("dragenter", over, true); document.addEventListener("dragover", over, true);
    document.addEventListener("drop", drop, true); document.addEventListener("dragleave", leave, true);
    document.addEventListener("scroll", scroll, true); window.addEventListener("resize", reset);
    return () => {
      generation.current++; reset(); observer.disconnect(); mutations.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("dragenter", over, true); document.removeEventListener("dragover", over, true);
      document.removeEventListener("drop", drop, true); document.removeEventListener("dragleave", leave, true);
      document.removeEventListener("scroll", scroll, true); window.removeEventListener("resize", reset);
    };
  }, [scopeKey, elementRef]);
  return <>
    {dragHint}
    {moving && workspaceRoot ? <InternalMoveDialog key={`move:${scopeKey}`} workspaceRoot={workspaceRoot} projectId={projectId}
      rootLabel={destination()} selection={moving} binding={moving.binding ?? navigationBinding} onClose={()=>setMoving(undefined)}
      onCommit={(owner,inputs)=>{
        const opening = generation.current;
        void results.run(owner,inputs,()=>opening === generation.current).catch(error=>{
          if (generation.current === opening) pushToast({tone:"error",title:"无法开始移动",detail:getErrorMessage(error)});
        });
      }} /> : null}
    {review.preview && choosing && workspaceRoot ? <FileDestinationPicker workspaceRoot={workspaceRoot}
      projectId={projectId} rootLabel={destination()} initialParent={review.preview.parent} binding={review.preview.binding}
      onCancel={()=>setChoosing(false)} onChoose={(next,owner)=>{
        setChoosing(false);
        void review.check(review.preview!.paths,next,true,review.preview!.move,owner);
      }}/> : review.preview ? <FileDropPreview parentLabel={destination(review.preview.parent)}
      plan={review.preview.plan} error={review.preview.error} onCancel={review.close} onConfirm={review.confirm}
      moveRequested={review.preview.move} copyInstead={review.copyInstead} onCopyInstead={review.setCopyInstead} onChooseParent={()=>setChoosing(true)}
      onRecheck={() => void review.check(review.preview!.paths, review.preview!.parent, true, review.preview!.move, review.preview!.binding)} /> : null}
    {results.recoveryFailure ? <span data-file-drop-block role="alert">{results.recoveryFailure}
      <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" onClick={results.retryRecovery}>重试读取移动恢复记录</ChromeButton>
      <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" onClick={results.dismissRecovery}>关闭提醒</ChromeButton></span> : null}
    {results.lookupFailure ? <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block title={results.lookupFailure} onClick={results.retryLookup}>重试读取拖入结果</ChromeButton> : null}
    {results.batches.length ? <FileDropResults key={scopeKey} batches={results.batches} onRetry={results.retry} onClear={results.clear} onDiscard={results.discard} onRecheck={(item,parent,owner) => {
      if (item.moveSource) setMoving({sources:[item.moveSource],parent,binding:owner});
      else void review.check([item.sourcePath],parent,true,!!item.moveRequested,owner);
    }} /> : null}
    {active ? createPortal(<div role="status" data-file-drop-hint className="pointer-events-none fixed bottom-6 left-1/2 z-[100] max-w-[calc(100vw-2rem)] -translate-x-1/2 break-words rounded-lg border border-border bg-bg px-4 py-2 text-ui text-text shadow-lg">
    {externalMove.readyTarget ? "移入文件 · 确认并写入成功后，符合条件的原件将移到系统回收站" : target.readyTarget
      ? `更新此文件版本 · ${target.readyTarget.managedPath} · v${target.readyTarget.expectedVersionNumber}，源文件保留`
      : `复制到 ${destination(directory.readyTarget?.id)}，源文件保留`}
  </div>, document.body) : null}
  </>;
}
