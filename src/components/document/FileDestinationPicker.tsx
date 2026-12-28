import { Button as ChromeButton } from "../../ui/shadcn/button";
import { useLayoutEffect, useRef, useState } from "react";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { getErrorMessage } from "../../lib/errors";
import { projectDirectoryApi, type ProjectDirectoryEntry } from "../../services/projectDirectoryApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { Dialog } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "./file-destination-picker.css";
interface Props {
  workspaceRoot: string; projectId: number | null; binding?: AgentWorkspaceBinding;
  rootLabel: string; initialParent: string;
  onChoose: (parentRelative: string, binding: AgentWorkspaceBinding) => void; onCancel: () => void;
}
function same(a: AgentWorkspaceBinding, b: AgentWorkspaceBinding) { return a.workspaceId === b.workspaceId && a.generation === b.generation; }
export function FileDestinationPicker(props: Props) {
  return <Picker key={JSON.stringify([props.workspaceRoot, props.projectId, props.binding, props.initialParent])} {...props} />;
}
function Picker({ workspaceRoot, projectId, binding, rootLabel, initialParent, onChoose, onCancel }: Props) {
  const [parent, setParent] = useState(initialParent);
  const [entries, setEntries] = useState<ProjectDirectoryEntry[]>([]);
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const expected = useRef(binding);
  const token = useRef(0);
  const closed = useRef(false);
  const current = (value: number) => !closed.current && token.current === value;
  async function verify(value: number) {
    const actual = await recordDocumentApi.bindingGet(workspaceRoot);
    if (!current(value)) return undefined;
    if (expected.current && !same(actual, expected.current)) throw new Error("工作区已变化，请关闭后重新选择目录。");
    expected.current = actual;
    return actual;
  }
  useLayoutEffect(() => {
    const value = ++token.current; setBusy(true); setError(""); setEntries([]); setPage(0);
    void (async () => {
      if (!await verify(value)) return;
      const result = await projectDirectoryApi.list(projectId, parent);
      if (!current(value) || !await verify(value)) return;
      setEntries(result.filter(entry => entry.kind === "directory"));
    })().catch(reason => { if (current(value)) setError(getErrorMessage(reason, "无法读取目录")); })
      .finally(() => { if (current(value)) setBusy(false); });
    return () => { token.current++; };
  }, [parent, attempt]);
  const cancel = () => { closed.current = true; token.current++; onCancel(); };
  async function choose() {
    if (busy || error) return;
    const value = ++token.current; setBusy(true); setError("");
    try {
      if (!await verify(value)) return;
      // Verify the chosen directory still exists and is readable. A parent can
      // disappear while the user is browsing this picker.
      await projectDirectoryApi.list(projectId, parent);
      if (!current(value)) return;
      const actual = await verify(value);
      if (actual && current(value)) onChoose(parent, actual);
    } catch (reason) { if (current(value)) setError(getErrorMessage(reason, "无法选择目录")); }
    finally { if (current(value)) setBusy(false); }
  }
  const pages = Math.max(1, Math.ceil(entries.length / 50));
  return <Dialog open title="选择目标目录" description="仅选择当前归属内的已有目录。此步骤不会移动或写入文件。" onClose={cancel} widthClassName="max-w-2xl" bodyClassName="file-destination-picker__body"
    footer={<><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block onClick={cancel}>取消</ChromeButton><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" data-file-drop-block disabled={busy || !!error} onClick={() => void choose()}>选择当前目录</ChromeButton></>}>
    <div className="file-destination-picker" data-file-drop-block>
      <p>当前位置：{rootLabel}{parent ? `/${parent}` : ""}</p>
      <nav aria-label="目录导航"><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={!parent} onClick={() => setParent("")}>返回根目录</ChromeButton><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={!parent} onClick={() => setParent(parent.includes("/") ? parent.slice(0, parent.lastIndexOf("/")) : "")}>返回上级</ChromeButton><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" onClick={() => setAttempt(value => value + 1)}>重试读取目录</ChromeButton></nav>
      {busy ? <p role="status">正在核对目录…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {!busy && !error && !entries.length ? <p>此目录没有子目录，可以选择当前目录。</p> : null}
      <div className="file-destination-picker__viewport"><HomeSidebarList key={`${parent}:${page}`} label="可选目标目录">
        {entries.slice(page * 50, (page + 1) * 50).map(entry => <ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" key={entry.relativePath} aria-label={`打开目录 ${entry.name}`} onClick={() => setParent(entry.relativePath)}>{entry.name}</ChromeButton>)}
      </HomeSidebarList></div>
      {pages > 1 ? <nav aria-label="目录分页"><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={!page} onClick={() => setPage(page - 1)}>上一页</ChromeButton><span>第 {page + 1} / {pages} 页</span><ChromeButton variant="ghost" size="xs" data-editor-action="true" type="button" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>下一页</ChromeButton></nav> : null}
    </div>
  </Dialog>;
}
