import { useEffect, useState } from "react";
import type { FileDropOutcome } from "../../services/fileDropApi";
import { getErrorMessage } from "../../lib/errors";
import { Dialog } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "./file-drop-results.css";

export type FileDropReport = { id: string; outcomes: FileDropOutcome[]; busy: boolean; error?: string };

export function FileDropResults({ batches, onRetry, onClear }: {
  batches: FileDropReport[]; onRetry: (id: string) => void; onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!batches.length) setOpen(false); }, [batches.length]);
  if (!batches.length) return null;
  return <div className="file-drop-results" data-file-drop-block>
    <button type="button" data-file-drop-block aria-label="查看拖入结果" onClick={() => setOpen(true)}>查看拖入结果</button>
    {open ? <Dialog open title="拖入结果" description="源文件保留。关闭后可再次查看和确认结果。" onClose={() => setOpen(false)} widthClassName="max-w-3xl" bodyClassName="file-drop-results__body"
      footer={<button type="button" data-file-drop-block onClick={onClear}>清除已完成记录</button>}>
      <div className="file-drop-results__viewport" data-file-drop-block><HomeSidebarList label="拖入批次结果">
        {batches.map((batch, index) => {
          const pendingReceipt = batch.outcomes.some(outcome => !!outcome.releaseError || (outcome.status === "error" && outcome.uncertain));
          return <section className="file-drop-results__batch" key={batch.id} aria-label={`拖入批次 ${index + 1}`}>
            <header><h3>批次 {index + 1}</h3>{batch.busy ? <span role="status">正在确认…</span> : null}
              {pendingReceipt || batch.error ? <button type="button" data-file-drop-block disabled={batch.busy} onClick={() => onRetry(batch.id)}>{pendingReceipt ? "重试确认" : "重试刷新"}</button> : null}</header>
            {batch.error ? <p className="file-drop-results__error">{batch.error}</p> : null}
            <ul>{batch.outcomes.map((outcome, outcomeIndex) => <li key={`${outcomeIndex}:${outcome.sourcePath}`}>
              <strong>{outcome.sourcePath.split(/[\\/]/).pop() || outcome.sourcePath}</strong>
              <p className="file-drop-results__path">{outcome.sourcePath}</p>
              {outcome.status === "success" ? <><p>{outcome.result.noChange ? `内容未变化 · 保留 v${outcome.result.versionNumber}` : `已复制 · v${outcome.result.versionNumber}`}</p>
                {outcome.result.cleanupWarning ? <p className="file-drop-results__warning">清理提醒：{outcome.result.cleanupWarning}</p> : null}</>
                : <p className="file-drop-results__error">{outcome.uncertain ? "结果待确认" : "未能导入"}：{getErrorMessage(outcome.error)}</p>}
              {outcome.releaseError ? <p className="file-drop-results__warning">文件仍被锁定，请重试确认。{getErrorMessage(outcome.releaseError)}</p> : null}
            </li>)}</ul>
          </section>;
        })}
      </HomeSidebarList></div>
    </Dialog> : null}
  </div>;
}
