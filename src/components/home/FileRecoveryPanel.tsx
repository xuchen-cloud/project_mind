import { History } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { fileOwnerScope, type ProjectDirectoryFile } from "../../lib/file-types";
import { getErrorMessage } from "../../lib/errors";
import { projectFileApi } from "../../services/projectFileApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import type { ProjectSidebarDocumentItem } from "../layout/ProjectSidebar";
import FileVersions from "../document/FileVersions";
import { ProjectFileIdentityActions } from "../document/ProjectFileIdentityActions";
import { FileStoragePreview } from "./FileStoragePreview";
import { FileRecoveryWorking } from "./FileRecoveryWorking";
import { HomeSidebarList } from "./HomeSidebarList";
import { Dialog } from "../../ui/components";
import "./file-recovery.css";

function relativePath(path: string, rootPath?: string) {
  const value = path.replaceAll("\\", "/");
  const root = rootPath?.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  return rootPath && value.startsWith(root) ? value.slice(root.length) : value;
}

export function FileRecoveryPanel({ documents, workspaceRoot, projectId, rootPath, navigationBinding, onChanged }: {
  documents: ProjectSidebarDocumentItem[]; workspaceRoot?: string; projectId: number | null; rootPath?: string; navigationBinding?: AgentWorkspaceBinding; onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number>();
  const item = documents.find(document => document.id === selected);
  useEffect(() => { if (!item) setSelected(undefined); }, [item]);
  return <section className="file-recovery" aria-label="文件异常处理">
    <button type="button" aria-label={`已移除与需要处理的文件（${documents.length}）`} aria-expanded={open} onClick={() => { setSelected(undefined); setOpen(value => !value); }}>
      <History size={14} aria-hidden="true" />已移除与需要处理{documents.length ? <span>{documents.length}</span> : null}
    </button>
    <FileStoragePreview workspaceRoot={workspaceRoot} projectId={projectId} navigationBinding={navigationBinding}/>
    {open ? <Dialog open title="文件异常处理" description="关闭不会丢弃内容。已提交的操作仍可能完成。" onClose={() => setOpen(false)} widthClassName="max-w-4xl" bodyClassName="file-recovery__dialog-body">
    <div className="file-recovery__panel">
      <header><strong>共 {documents.length} 个文件</strong><button type="button" onClick={() => setOpen(false)}>关闭异常处理</button></header>
      <div className="file-recovery__list"><HomeSidebarList label="异常文件选择">
      {!documents.length ? <p>没有需要处理的文件。</p> : null}
      {(["missing", "other"] as const).map(group => <div key={group}>
        <h4>{group === "missing" ? "已移除" : "需要处理"}</h4>
        <div className="file-recovery__group">
          {documents.filter(document => group === "missing" ? document.health === "missing" : document.health !== "missing").map(document => <button key={document.id} type="button" aria-pressed={selected === document.id} aria-label={`${document.name} · ${document.health === "missing" ? "已移除" : "需要处理"}`} onClick={() => setSelected(document.id)}>{document.name}<small>{relativePath(document.managedPath ?? "", rootPath)}</small></button>)}
        </div>
      </div>)}
      </HomeSidebarList></div>
      <div className="file-recovery__detail"><HomeSidebarList label="恢复操作内容">
      {item ? <Recovery key={JSON.stringify([workspaceRoot, projectId, item.id, navigationBinding])} item={item} navigationBinding={navigationBinding} workspaceRoot={workspaceRoot} projectId={projectId} onChanged={onChanged} onClose={() => setSelected(undefined)} /> : <p>选择文件查看恢复操作。</p>}
      </HomeSidebarList></div>
    </div></Dialog> : null}
  </section>;
}
function Recovery({ item, workspaceRoot, projectId, navigationBinding, onChanged, onClose }: {
  item: ProjectSidebarDocumentItem; navigationBinding?: AgentWorkspaceBinding; workspaceRoot?: string; projectId: number | null; onChanged: () => void; onClose: () => void;
}) {
  const [binding, setBinding] = useState<AgentWorkspaceBinding>();
  const [file, setFile] = useState<ProjectDirectoryFile>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(false);
  const token = useRef(0);
  const object = binding ? { workspaceId: binding.workspaceId, scope: fileOwnerScope(projectId), kind: "file" as const, id: String(item.id) } : undefined;
  async function check() {
    const current = ++token.current; setBusy(true); setError(""); setFile(undefined);
    try {
      if (!workspaceRoot) throw new Error("工作区信息尚未就绪，请稍后重试。");
      const next = await recordDocumentApi.bindingGet(workspaceRoot);
      if (current !== token.current) return;
      const expected = navigationBinding ?? binding;
      if (expected && (expected.workspaceId !== next.workspaceId || expected.generation !== next.generation)) {
        throw new Error("工作区已切换，请关闭此窗口并刷新文件列表。");
      }
      setBinding(next);
      const result = await projectFileApi.resolve(next, { workspaceId: next.workspaceId, scope: fileOwnerScope(projectId), kind: "file", id: String(item.id) });
      if (current !== token.current) return;
      setFile(result);
      if (result.state === "ready") onChanged();
    } catch (reason) { if (current === token.current) setError(getErrorMessage(reason)); }
    finally { if (current === token.current) setBusy(false); }
  }
  useEffect(() => { void check(); return () => { token.current++; }; }, []);
  async function restore() {
    if (!binding || !object || !file?.contentHash || busy) return;
    const current = ++token.current; setBusy(true); setError("");
    try {
      const result = await projectFileApi.recoverMissing(binding, object, file.versionNumber, file.contentHash);
      if (current !== token.current) return;
      setFile(result); if (result.state === "ready") onChanged(); else throw new Error("恢复未完成，请重新核对；技术原因可在详情中查看。");
    } catch (reason) { if (current === token.current) setError(getErrorMessage(reason)); }
    finally { if (current === token.current) setBusy(false); }
  }
  return <section aria-label={`${item.name}恢复操作`}>
    <header><strong>{item.name}</strong><button type="button" onClick={onClose}>关闭文件处理</button></header>
    {busy ? <p role="status">正在核对文件…</p> : null}
    {error ? <div><p role="alert">{error}</p><button type="button" onClick={() => setError("")}>关闭恢复提示</button></div> : null}
    {file ? <><p>{file.relativePath} · {{ ready: "已核对", missing: "文件已移除", ambiguous: "身份待确认", unavailable: "暂时不可用" }[file.state]}</p>{file.reason ? <details><summary>查看技术详情</summary><p>{file.reason}</p></details> : null}</> : null}
    <button type="button" disabled={busy} onClick={() => void check()}>重新核对文件</button>
    {binding && object ? <>
      <button type="button" onClick={() => setHistory(true)}>查看保留的历史</button>
      {file?.state === "missing" ? <button type="button" disabled={busy || !file.contentHash} onClick={() => void restore()}>恢复最新归档到原位置</button> : null}
      {workspaceRoot ? <ProjectFileIdentityActions workspaceRoot={workspaceRoot} projectId={projectId} fileId={item.id} visible candidateBinding={binding} onChanged={() => { onChanged(); void check(); }} /> : null}
      <FileRecoveryWorking binding={binding} object={object} onRecovered={next => {
        ++token.current;
        setBusy(false); setFile(next); setError(""); onChanged();
      }} />
      {history ? <FileVersions binding={binding} object={object} title={item.name} mimeType={item.mimeType} onClose={() => setHistory(false)} onRestored={onChanged} /> : null}
    </> : null}
  </section>;
}
