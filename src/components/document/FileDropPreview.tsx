import { Button as ChromeButton } from "../../ui/shadcn/button";
import { PROJECT_DOCUMENT_FORMATS } from "../../lib/project-document";
import { useLayoutEffect, useRef, useState } from "react";
import type { FileDropPlan } from "../../services/fileDropPlanApi";
import { Button, Dialog } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "./file-drop-preview.css";

type Choice = "keep" | "skip" | "update";
interface Props {
  parentLabel: string; plan?: FileDropPlan; error?: string;
  onCancel: () => void; onRecheck: () => void;
  onConfirm: (choices: Record<number, Choice>, move?:boolean) => void;
  moveRequested?: boolean;
  copyInstead?: boolean; onCopyInstead?: (value:boolean)=>void;
  onChooseParent?: () => void;
}
function size(value: number | null) { return value === null ? "大小未知" : `${value.toLocaleString("zh-CN")} B`; }
function time(value: number | null) { return value === null ? "修改时间未知" : new Date(value).toLocaleString("zh-CN"); }

export function FileDropPreview({ parentLabel, plan, error, onCancel, onRecheck, onConfirm, moveRequested, onChooseParent, copyInstead=false, onCopyInstead }: Props) {
  const move = !!moveRequested && !copyInstead;
  const [selection, setSelection] = useState<{ plan: FileDropPlan | undefined; choices: Record<number, Choice>; page: number; issue?: number }>({ plan, choices: {}, page: 0 });
  if (selection.plan !== plan) setSelection({ plan, choices: {}, page: 0 });
  const { choices, page }: Pick<typeof selection, "choices" | "page"> = selection.plan === plan ? selection : { choices: {}, page: 0 };
  const setChoices = (change: (previous: Record<number, Choice>) => Record<number, Choice>) => setSelection(previous => ({ ...previous, choices: change(previous.choices) }));
  const setPage = (page: number) => setSelection(previous => ({ ...previous, page, issue: undefined }));
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (selection.issue !== undefined) viewport.current?.querySelector<HTMLElement>(`[data-preview-index="${selection.issue}"]`)?.focus();
  }, [page, selection.issue, plan]);
  const entries = plan?.entries ?? [];
  if (!error && entries.length > 0 && entries.every(entry => entry.noDocuments)) {
    return <Dialog open title="没有可导入的文档" onClose={onCancel}
      footer={<>
        <Button data-file-drop-block onClick={onRecheck}>重新检查</Button>
        <Button variant="primary" data-file-drop-block onClick={onCancel}>关闭</Button>
      </>}>
      <p data-file-drop-block>仅支持 {PROJECT_DOCUMENT_FORMATS}。原文件都保留在原处。</p>
    </Dialog>;
  }
  const effective: Record<number, Choice> = {};
  const destinations: string[] = [];
  const controlled: boolean[] = [];
  const stack: Array<{ source: string; relative: string; destination: string; skip: boolean; controlsChildren: boolean }> = [];
  const issues: number[] = [];
  let skipped = 0;
  let hasDirectory = false;
  // Native plans are preorder. Each directory enters and leaves this stack once.
  // Check physical source ancestry too, so equal top-level names stay separate.
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    const source = entry.sourcePath.replaceAll("\\", "/").replace(/\/$/, "");
    while (stack.length && (!source.startsWith(stack[stack.length - 1].source + "/") || !entry.relativePath.startsWith(stack[stack.length - 1].relative + "/"))) stack.pop();
    const parent = stack[stack.length - 1];
    controlled[index] = !!parent?.controlsChildren;
    effective[index] = entry.problem !== null || parent?.skip ? "skip" : controlled[index] ? "keep" : choices[index] ?? "keep";
    if (effective[index] === "skip") skipped++;
    let destination = parent ? parent.destination + entry.relativePath.slice(parent.relative.length) : entry.relativePath;
    if (!controlled[index] && entry.conflict && effective[index] === "keep") {
      destination = destination.slice(0, destination.lastIndexOf("/") + 1) + entry.conflict.suggestedName;
    }
    destinations[index] = destination;
    if (entry.problem !== null || entry.conflict) issues.push(index);
    if (entry.directory) {
      hasDirectory = true;
      stack.push({ source, relative: entry.relativePath, destination, skip: effective[index] === "skip", controlsChildren: controlled[index] || !!entry.conflict || effective[index] === "skip" });
    }
  }
  const resourceNotice = hasDirectory && entries.some(entry => !entry.directory && /\.(?:html?|md|markdown)$/i.test(entry.relativePath) && entry.problem === null)
    && entries.some(entry => !entry.directory && entry.noDocuments);
  const executable = entries.length - skipped;
  const updates = Object.values(effective).filter(choice => choice === "update").length;
  const eligible = entries.filter((entry,index) => effective[index] !== "skip" && entry.canMove && entry.moveProof && !entry.directory).length;
  const confirmLabel = move ? `确认移入 ${eligible} 个文件${executable>eligible ? `并复制 ${executable-eligible} 项` : ""}${updates ? `（更新 ${updates} 个版本）` : ""}` : updates === 0 ? "确认复制" : updates === executable
    ? `确认更新 ${updates} 个文件` : `确认复制并更新 ${updates} 个文件`;
  const pageCount = Math.max(1, Math.ceil(entries.length / 50));
  const visible = entries.slice(page * 50, (page + 1) * 50);
  const destination = (index: number) => destinations[index];
  const nextIssue = () => {
    const next = issues.find(index => selection.issue === undefined ? index >= page * 50 : index > selection.issue) ?? issues[0];
    if (next !== undefined) setSelection(previous => ({ ...previous, page: Math.floor(next / 50), issue: next }));
  };
  return <Dialog open title={move ? "确认移入文件" : "确认复制文件"} description={move
    ? `移入到 ${parentLabel}。目标写入并核验成功后，才会把原件移到系统回收站。内容未变化时保留原件。`
    : `复制到：${parentLabel}。源文件不会删除。`} onClose={onCancel} widthClassName="max-w-4xl" bodyClassName="file-drop-preview__body"
    footer={<><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block onClick={onCancel}>取消</ChromeButton><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block disabled={!plan && !error} onClick={onRecheck}>重新检查</ChromeButton><ChromeButton variant="layout" size="layout" type="button" data-file-drop-block disabled={!plan || !!error || !executable || (move && !eligible)} className="file-drop-preview__confirm" onClick={() => move ? onConfirm(effective,true) : onConfirm(effective)}>{confirmLabel}</ChromeButton></>}>
    <div className="file-drop-preview" data-file-drop-block>
      {moveRequested && (plan || error) ? <div className="file-drop-preview__mode">
        {plan ? <label><input type="checkbox" checked={copyInstead} onChange={event=>onCopyInstead?.(event.target.checked)}/>改为仅复制，保留所有原件</label> : null}
        {onChooseParent ? <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" onClick={onChooseParent}>更改目录</ChromeButton> : null}
      </div> : null}
      {move && plan && eligible < executable ? <p>目录、目录内文件和无法安全回收的来源只可复制。{!eligible ? "请改为仅复制，或取消后重新选择文件。" : ""}</p> : null}
      {!plan && !error ? <p role="status">正在检查目录与同名文件…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {resourceNotice ? <p>图片、样式等资源不会一起导入。需要保持页面完整时，请在系统文件夹中复制完整目录。</p> : null}
      {plan ? <><p>总计 {entries.length} 项 · 跳过 {skipped} 项 · 新增 {executable - updates} 项{updates ? ` · 更新 ${updates} 个文件，保留原版本` : ""}</p>{entries.some(entry => entry.directory && entry.conflict && !entry.problem) ? <p>选择保留两份时，整个文件夹会自动改名。</p> : null}
      {pageCount > 1 ? <nav className="file-drop-preview__pages" aria-label="预检分页"><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</ChromeButton><span>第 {page + 1} / {pageCount} 页</span><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>下一页</ChromeButton><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={!issues.length} onClick={nextIssue}>定位下个问题或同名项</ChromeButton></nav> : null}
      <div ref={viewport} className="file-drop-preview__viewport"><HomeSidebarList key={page} label="复制预检项目">
        <ol>{visible.map((entry, offset) => {
          const index = page * 50 + offset;
          return <li key={`${index}:${entry.relativePath}`} data-preview-index={index} tabIndex={-1}>
            <h3>{entry.directory ? "目录" : "文件"}：{entry.relativePath}</h3>
            {move && effective[index] !== "skip" ? <p>{entry.canMove && entry.moveProof ? "移入 · 成功后回收原件" : "仅复制 · 保留原件"}</p> : null}
            <p className="file-drop-preview__path">来源：{entry.sourcePath}</p>
            <p>{entry.directory ? "目录" : size(entry.size)} · {time(entry.modifiedMs)}</p>
            {entry.problem !== null ? <p>跳过：{entry.problem}</p> : <>
              {controlled[index] ? <p>随父目录处理：{effective[index] === "skip" ? "跳过" : "复制"}</p> : <fieldset aria-label={`${entry.relativePath}处理方式`}>
                <legend>处理方式</legend>
                <label><input type="radio" name={`choice-${index}`} checked={effective[index] === "keep"} onChange={() => setChoices(previous => ({ ...previous, [index]: "keep" }))} />{entry.conflict ? "保留两份" : move && entry.canMove && entry.moveProof ? "移入" : "复制"}</label>
                <label><input type="radio" name={`choice-${index}`} checked={effective[index] === "skip"} onChange={() => setChoices(previous => ({ ...previous, [index]: "skip" }))} />跳过</label>
                {!entry.directory && entry.conflict?.update ? <label><input type="radio" name={`choice-${index}`} checked={effective[index] === "update"} onChange={() => setChoices(previous => ({ ...previous, [index]: "update" }))} />更新现有文件 · 现版 v{entry.conflict.update.expectedVersionNumber}</label> : null}
              </fieldset>}
              {entry.conflict ? <div className="file-drop-preview__conflict"><p>同名问题：{entry.conflict.reason}</p><p>现有目标：{parentLabel}/{entry.relativePath}</p><p>目标项：{size(entry.conflict.size)} · {time(entry.conflict.modifiedMs)}</p>
                {!entry.directory && entry.conflict.update ? <p>当前文件位置：{entry.conflict.update.managedPath}</p> : null}</div> : null}
              {effective[index] !== "skip" ? <><p>目标位置：{parentLabel}/<span>{destination(index)}</span></p>{entry.conflict && effective[index] === "keep" ? <p>新名称：{destination(index).split("/").pop()}</p> : null}</> : <p>将跳过此项</p>}
            </>}
          </li>;
        })}</ol>
      </HomeSidebarList></div></> : null}
    </div>
  </Dialog>;
}
