import { Button as ChromeButton } from "../../ui/shadcn/button";
import { useEffect, useState } from "react";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import type { FileDropOutcome } from "../../services/fileDropApi";
import { getErrorMessage } from "../../lib/errors";
import { Dialog } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "./file-drop-results.css";

export type FileDropReport = { id: string; action?:"移动"|"移入"|"复制"; binding?:AgentWorkspaceBinding; outcomes: FileDropOutcome[]; busy: boolean; progress?: {completed:number;total:number}; pause?:()=>void; pausing?:boolean; remaining?:number; error?: string };

export function FileDropResults({ batches, onRetry, onClear, onRecheck, onDiscard }: {
  batches: FileDropReport[]; onRetry: (id: string) => void; onClear: () => void; onRecheck?: (item:FileDropOutcome,parent:string,binding?:AgentWorkspaceBinding) => void; onDiscard?: (id:string) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, number>>({});
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!batches.length) setOpen(false); }, [batches.length]);
  if (!batches.length) return null;
  return <div className="file-drop-results" data-file-drop-block>
    <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block aria-label="查看拖入结果" onClick={() => setOpen(true)}>查看拖入结果{batches[0].progress ? ` · ${batches[0].progress.completed}/${batches[0].progress.total}` : ""}</ChromeButton>
    {open ? <Dialog open title="拖入结果" description="关闭后可再次查看结果。待确认的操作请先重试确认，避免重复操作。" onClose={() => setOpen(false)} widthClassName="max-w-3xl" bodyClassName="file-drop-results__body"
      footer={<ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block onClick={onClear}>清除已完成记录</ChromeButton>}>
      <div className="file-drop-results__viewport" data-file-drop-block><HomeSidebarList label="拖入批次结果">
        {batches.map((batch, index) => {
          const action = batch.action ?? "复制";
          const pendingReceipt = batch.outcomes.some(outcome => !!outcome.releaseError || (outcome.status === "error" && outcome.uncertain));
          const limit = expanded[batch.id] ?? 50;
          const ordered = batch.outcomes.length > 50 ? [...batch.outcomes].sort((a,b) => Number(b.status === "error") - Number(a.status === "error")) : batch.outcomes;
          return <section className="file-drop-results__batch" key={batch.id} aria-label={`拖入批次 ${index + 1}`}>
            <header><h3>批次 {index + 1} · {action}</h3>{batch.busy ? <span role="status">{batch.progress ? `正在${action} ${batch.progress.completed} / ${batch.progress.total}，关闭后继续` : "正在确认…"}</span> : null}
              {batch.pause ? <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" onClick={batch.pause}>暂停后续{action}</ChromeButton> : null}
              {batch.pausing ? <span>当前项完成后暂停</span> : null}
              {batch.remaining ? <>
                <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={batch.busy} onClick={() => onRetry(batch.id)}>继续{action}剩余 {batch.remaining} 项</ChromeButton>
                {!pendingReceipt && !batch.error && onDiscard ? <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={batch.busy} onClick={() => onDiscard(batch.id)}>结束批次，保留已完成项</ChromeButton> : null}
              </> : pendingReceipt || batch.error ? <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block disabled={batch.busy} onClick={() => onRetry(batch.id)}>{pendingReceipt ? "重试确认" : "重试刷新"}</ChromeButton> : null}</header>
            {batch.error ? <p className="file-drop-results__error">{batch.error}</p> : null}
            <ul>{ordered.slice(0,limit).map((outcome, outcomeIndex) => <li key={`${outcomeIndex}:${outcome.sourcePath}`}>
              <strong>{outcome.sourcePath.split(/[\\/]/).pop() || outcome.sourcePath}</strong>
              <p className="file-drop-results__path">{outcome.sourcePath}</p>
              {outcome.destination ? <p className="file-drop-results__path">目标位置 · {outcome.destination}</p> : null}
              {outcome.status === "moved" ? <p>已移动 · 保留 v{outcome.versionNumber}</p> : outcome.status === "directory" ? <p>已创建目录</p> : outcome.status === "success" ? <><p>{outcome.result.noChange ? `内容未变化 · 保留 v${outcome.result.versionNumber}${outcome.moveRequested ? " · 原件保留" : ""}` : outcome.moveRequested ? `目标已保存 · v${outcome.result.versionNumber}${outcome.result.cleanupWarning ? "" : " · 原件已移到系统回收站"}` : `已复制 · v${outcome.result.versionNumber}`}</p>
                {outcome.moveRequested && outcome.result.recycleName && !outcome.result.cleanupWarning && !outcome.result.noChange
                  ? <p className="file-drop-results__path">回收站中查找 · {outcome.result.recycleName}</p> : null}
                {outcome.result.cleanupWarning ? <p className="file-drop-results__warning">清理提醒：{outcome.result.cleanupWarning}</p> : null}</>
                : <p className="file-drop-results__error">{outcome.uncertain ? "结果待确认" : action === "移动" ? "未能移动" : "未能导入"}：{getErrorMessage(outcome.error)}</p>}
              {outcome.status === "error" && !outcome.uncertain && !outcome.releaseError && outcome.recheckParent !== undefined && onRecheck ?
                <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block disabled={batch.busy} onClick={() => {
                  setOpen(false);
                  onRecheck(outcome, outcome.recheckParent!, batch.binding);
                }}>重新检查此项</ChromeButton> : null}
              {outcome.releaseError ? <p className="file-drop-results__warning">文件仍被锁定，请重试确认。{getErrorMessage(outcome.releaseError)}</p> : null}
            </li>)}</ul>
            {ordered.length > limit ? <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block onClick={() => setExpanded(previous => ({...previous,[batch.id]:limit+50}))}>显示更多结果（剩余 {ordered.length-limit} 项）</ChromeButton> : null}
          </section>;
        })}
      </HomeSidebarList></div>
    </Dialog> : null}
  </div>;
}
