import { Button as ChromeButton } from "../../ui/shadcn/button";
import { useLayoutEffect, useRef, useState } from "react";
import { getErrorMessage } from "../../lib/errors";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { inspectFileMoves, internalMoveInputs, type MoveEntry, type MoveSource } from "../../services/fileMoveApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { Dialog } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import { FileDestinationPicker } from "./FileDestinationPicker";
import type { FileDropInput } from "../../services/fileDropApi";

export interface MoveSelection { sources: MoveSource[]; parent: string | null; binding?: AgentWorkspaceBinding }

export function InternalMoveDialog({ workspaceRoot, projectId, rootLabel, selection, binding, onClose, onCommit }: {
  workspaceRoot:string; projectId:number|null; rootLabel:string; selection:MoveSelection; binding?:AgentWorkspaceBinding;
  onClose:()=>void; onCommit:(owner:AgentWorkspaceBinding, inputs:FileDropInput[])=>void;
}) {
  const [parent, setParent] = useState(selection.parent ?? "");
  const [choosing, setChoosing] = useState(selection.parent === null);
  const [entries, setEntries] = useState<MoveEntry[]>([]);
  const [skipped, setSkipped] = useState(new Set<number>());
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  const verified = useRef(binding);
  const submitted = useRef(false);
  useLayoutEffect(() => {
    if (choosing) return;
    let active = true;
    setEntries([]); setSkipped(new Set()); setPage(0); setError("");
    void (async () => {
      try {
        const current = await recordDocumentApi.bindingGet(workspaceRoot);
        if (!active) return;
        const before = verified.current;
        if (before && (before.workspaceId !== current.workspaceId || before.generation !== current.generation)) {
          throw new Error("工作区已切换，请关闭后重新拖动。");
        }
        verified.current = current;
        const next = await inspectFileMoves(current,projectId,parent,selection.sources);
        if (active) setEntries(next);
      } catch (reason) { if (active) setError(getErrorMessage(reason)); }
    })();
    return () => { active = false; };
  }, [selection, parent, projectId, workspaceRoot, choosing, attempt]);
  if (choosing) return <FileDestinationPicker workspaceRoot={workspaceRoot} projectId={projectId} rootLabel={rootLabel}
    initialParent={parent} binding={verified.current} onCancel={onClose}
    onChoose={(next, owner) => { verified.current = owner; setParent(next); setChoosing(false); }} />;
  const inputs = internalMoveInputs(entries, skipped);
  const busy = !error && !entries.length;
  const confirm = () => {
    if (!inputs.length || submitted.current || !verified.current) return;
    submitted.current = true;
    onCommit(verified.current, inputs);
    onClose();
  };
  const issues = entries.filter(entry=>entry.problem).length;
  return <Dialog open title="移动文件" description={`移动到 ${[rootLabel,parent].filter(Boolean).join("/")}。保留原文件身份和全部历史版本。`}
    onClose={onClose} widthClassName="max-w-3xl" bodyClassName="file-drop-preview__body"
    footer={<><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" onClick={onClose}>取消</ChromeButton>
      <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" onClick={()=>setChoosing(true)}>更改目录</ChromeButton>
      <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={busy} onClick={()=>setAttempt(value=>value+1)}>重新检查</ChromeButton>
      <ChromeButton variant="layout" size="layout" type="button" className="file-drop-preview__confirm" disabled={!inputs.length} onClick={confirm}>确认移动 {inputs.length} 个文件</ChromeButton></>}>
    <div className="file-drop-preview" data-file-drop-block>
      {busy ? <p role="status">正在核对文件版本和目录…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {entries.length ? <>
        <p>共 {entries.length} 个文件 · 跳过 {entries.length-inputs.length} 个{issues ? `（其中 ${issues} 个需要处理）` : ""}</p>
        {entries.length > 50 ? <nav className="file-drop-preview__pages" aria-label="移动预检分页">
          <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={!page} onClick={()=>setPage(page-1)}>上一页</ChromeButton>
          第 {page+1} / {Math.ceil(entries.length/50)} 页
          <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={(page+1)*50>=entries.length} onClick={()=>setPage(page+1)}>下一页</ChromeButton>
        </nav> : null}
        <div className="file-drop-preview__viewport"><HomeSidebarList key={page} label="待移动文件">
          <ol>{entries.slice(page*50,page*50+50).map(({operation,source,problem,renamed},offset)=>{
            const index=page*50+offset;
            return <li key={source.documentId}>
              <label><input type="checkbox" checked={!!operation && !skipped.has(index)} disabled={!operation}
                onChange={()=>setSkipped(previous=>{
                  const next=new Set(previous);
                  if (next.has(index)) next.delete(index); else next.add(index);
                  return next;
                })} />{source.sourceRelative} · v{source.expectedVersionNumber}</label>
              {problem ? <p className="file-drop-results__error">{problem}</p> : null}
              {operation ? <p>{renamed ? "同名，改名移动并保留两份" : "移到"} · {operation.targetRelative}</p> : null}
            </li>;
          })}</ol>
        </HomeSidebarList></div>
      </> : null}
    </div>
  </Dialog>;
}
