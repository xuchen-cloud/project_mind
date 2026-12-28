import { Button as ChromeButton } from "../../ui/shadcn/button";
import { getErrorMessage } from "../../lib/errors";
import { useEffect, useMemo, useRef, useState } from "react";
import { diffLines } from "diff";
import type { AgentObjectRef, AgentWorkspaceBinding } from "../../lib/agent-types";
import type { FileSourcePage, FileVersionMetadata, FileVersionPage } from "../../lib/file-types";
import { formatDateTime } from "../../lib/formatters";
import { sameFileOwner } from "../../lib/file-types";
import { projectFileApi } from "../../services/projectFileApi";
import { fileWorkingApi } from "../../services/fileWorkingApi";
import { fileDocumentApi } from "../../services/fileDocumentApi";
import { exportFileHistory } from "../../services/fileHistoryApi";
import { desktopApi } from "../../services/desktopApi";
import { AgentApiError } from "../../services/agentApi";
import { Button, Dialog } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "./file-versions.css";

function failureMessage(error: unknown) {
  if (error instanceof AgentApiError) {
    switch (error.code) {
      case "REVISION_CONFLICT": return "当前版本已经变化。请重新读取历史，再决定是否恢复。";
      case "FILE_CHANGED_UNREGISTERED": return "文件已在应用外修改。请先登记当前内容为新版本，再重新读取历史。";
      case "SOURCE_CHANGED": return "此版本的文件内容与登记校验值不同。请重新读取历史；当前文件发生外部修改时，请先登记当前内容。";
      case "SOURCE_NOT_READY": return "此版本尚无可核验的原件，或不支持文本读取。未经核验的旧版本不能恢复；可先登记当前内容为新版本。";
      case "WORKSPACE_CHANGED": return "工作区已切换，请关闭后重新打开版本历史。";
    }
  }
  return getErrorMessage(error);
}

function versionLabel(version: FileVersionMetadata) {
  return `v${version.versionNumber} · ${version.displayName || version.name}${version.isImportant ? " · 重要版本" : ""}`;
}

/** Source pages replace each other; comparison reads one bounded complete snapshot per side. */
export default function FileVersions({ binding, object, title, mimeType, onClose, onRestored, onRegisterCurrent, onPreviewVersion }: {
  binding: AgentWorkspaceBinding; object: AgentObjectRef; title: string; mimeType?: string;
  onClose: () => void; onRestored?: () => void | Promise<unknown>;
  onRegisterCurrent?: (expectedVersionNumber: number) => Promise<unknown>;
  onPreviewVersion?: (version: FileVersionMetadata) => void | Promise<void>;
}) {
  const [page, setPage] = useState<FileVersionPage | null>(null);
  const [selected, setSelected] = useState<FileVersionMetadata | null>(null);
  const [source, setSource] = useState<FileSourcePage | null>(null);
  const [comparison, setComparison] = useState<{ before: FileSourcePage; after: FileSourcePage } | null>(null);
  const [busy, setBusy] = useState(false);
  const [exportPicking, setExportPicking] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const exportRequest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const identity = `${binding.workspaceId}:${binding.generation}:${JSON.stringify(object)}`;
  const currentIdentity = useRef(identity); currentIdentity.current = identity;
  const generation = useRef(0);
  const active = useRef(false);
  const actionId = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  useEffect(() => { actionId.current++; exportRequest.current++; active.current = false; setBusy(false); setNotice(null); setExportPicking(false); setExportFailed(false); }, [identity]);
  useEffect(() => {
    const token = ++generation.current;
    setLoading(true); setPage(null); setSelected(null); setSource(null); setComparison(null); setError(null);
    void fileDocumentApi.versionsList(binding, { object, limit: 50 }).then(result => {
      if (mounted.current && token === generation.current) setPage(result);
    }).catch(failure => { if (mounted.current && token === generation.current) setError(failureMessage(failure)); }).finally(() => { if (mounted.current && token === generation.current) setLoading(false); });
  }, [identity, refresh]);

  async function action(work: () => Promise<void>) {
    if (active.current) return;
    const captured = currentIdentity.current;
    const operation = ++actionId.current;
    active.current = true; setBusy(true); setError(null); setNotice(null);
    try { await work(); }
    catch (failure) { if (mounted.current && captured === currentIdentity.current) setError(failureMessage(failure)); }
    finally { if (operation === actionId.current) { active.current = false; if (mounted.current && captured === currentIdentity.current) setBusy(false); } }
  }
  function stillCurrent(captured: string) { return mounted.current && captured === currentIdentity.current; }
  async function older() {
    if (!page || page.nextCursor === null) return;
    const baseline = page; const captured = identity;
    await action(async () => {
      const result = await fileDocumentApi.versionsList(binding, { object, cursor: baseline.nextCursor, limit: 50 });
      if (!stillCurrent(captured)) return;
      if (result.currentVersionNumber !== baseline.currentVersionNumber || result.currentContentHash !== baseline.currentContentHash) {
        setError("当前版本已经变化。请重新读取历史。"); return;
      }
      setPage({ ...baseline, versions: [...baseline.versions, ...result.versions.filter(version => !baseline.versions.some(old => old.id === version.id))], nextCursor: result.nextCursor });
    });
  }
  const textFile = (version: FileVersionMetadata) => mimeType?.startsWith("text/") || /\.(txt|md|markdown|html?|csv|json|ya?ml|xml|log|js|ts|css)$/i.test(version.name);
  async function read(version: FileVersionMetadata, cursor: string | null = null) {
    const captured = identity;
    setSelected(version); setSource(null); setComparison(null); setExportFailed(false);
    if (!textFile(version)) { setError(null); return; }
    await action(async () => {
      const result = await fileDocumentApi.sourceRead(binding, { object, versionNumber: version.versionNumber, expectedContentHash: version.contentHash, cursor, budgetChars: 4000 });
      if (stillCurrent(captured)) setSource(result);
    });
  }
  async function compare() {
    if (!selected || !page) return;
    const captured = identity; const baseline = page; const version = selected;
    await action(async () => {
      const [before, after] = await Promise.all([
        fileDocumentApi.sourceRead(binding, { object, versionNumber: version.versionNumber, expectedContentHash: version.contentHash, budgetChars: 24000 }),
        fileDocumentApi.sourceRead(binding, { object, versionNumber: baseline.currentVersionNumber, expectedContentHash: baseline.currentContentHash, budgetChars: 24000 }),
      ]);
      if (!stillCurrent(captured)) return;
      if (!before.complete || !after.complete || before.totalChars > 24000 || after.totalChars > 24000) {
        setComparison(null); setNotice(`文本超过完整比较预算，尚未比较全文。选中归档 v${version.versionNumber} 已读取 ${before.startChar}–${before.endChar} / ${before.totalChars} 字符；最新归档 v${baseline.currentVersionNumber} 已读取 ${after.startChar}–${after.endChar} / ${after.totalChars} 字符。每侧最多读取 24000 字符，请按固定版本分页查看原文；不包含正在编辑的工作内容。`); return;
      }
      setComparison({ before, after });
    });
  }
  async function restore() {
    if (!selected || !page || !page.currentContentHash || !selected.contentHash) return;
    const captured = identity;
    const input = { object, versionId: selected.id, expectedVersionNumber: page.currentVersionNumber, expectedContentHash: page.currentContentHash };
    const requestId = crypto.randomUUID();
    await action(async () => {
      if (!await desktopApi.confirm(`将 ${versionLabel(selected)} 恢复为新版本？当前内容和已有历史都会保留。`, "恢复文件版本")) return;
      if (!stillCurrent(captured)) return;
      const sameObject = (actual: AgentObjectRef) => actual.workspaceId === object.workspaceId && actual.kind === object.kind
        && actual.id === object.id && sameFileOwner(actual.scope, object.scope);
      const changed = () => new AgentApiError({code:"REVISION_CONFLICT",message:"文件内容已变化，请重新核对。",retryable:false});
      const refreshProtectedHistory = async () => {
        const updated = await fileDocumentApi.versionsList(binding, {object,limit:50});
        if (!sameObject(updated.object)) throw changed();
        if (stillCurrent(captured)) setPage(updated);
        return updated;
      };
      const current = await projectFileApi.resolve(binding, object);
      if (!stillCurrent(captured)) return;
      if (current.state !== "ready" || !sameObject(current.object) || current.versionNumber !== input.expectedVersionNumber || current.contentHash !== input.expectedContentHash) {
        await refreshProtectedHistory();
        throw changed();
      }
      if (current.workingHash) {
        const protectedStatus = await fileWorkingApi.archive(binding, object);
        if (!stillCurrent(captured)) return;
        // Retain the protected head even when restore fails, so a retry checks
        // newly edited content against the archive that actually exists now.
        const updated = await refreshProtectedHistory();
        if (!stillCurrent(captured)) return;
        if (!sameObject(protectedStatus.object) || protectedStatus.pendingArchive || protectedStatus.contentHash !== current.workingHash
          || !(protectedStatus.archivedVersionNumber === input.expectedVersionNumber + 1
            || (protectedStatus.archivedVersionNumber === input.expectedVersionNumber && protectedStatus.contentHash === input.expectedContentHash))
          || updated.currentVersionNumber !== protectedStatus.archivedVersionNumber
          || updated.currentContentHash !== protectedStatus.contentHash) throw changed();
        input.expectedVersionNumber = protectedStatus.archivedVersionNumber;
        input.expectedContentHash = protectedStatus.contentHash;
      }
      const result = await fileDocumentApi.restore(binding, input, requestId);
      if (!stillCurrent(captured)) return;
      await onRestored?.();
      if (!stillCurrent(captured)) return;
      setRefresh(value => value + 1);
      setNotice(result.receipt.noChange ? `内容未变化，保留 v${result.receipt.versionNumber}。` : `已恢复为 v${result.receipt.versionNumber}。`);
    });
  }
  function cancelExport() {
    exportRequest.current++;
    actionId.current++;
    active.current = false;
    setBusy(false); setExportPicking(false); setExportFailed(false); setError(null);
  }
  async function exportCopy() {
    if (active.current || !selected?.contentHash) return;
    const version = selected;
    const captured = identity;
    const request = ++exportRequest.current;
    const current = () => stillCurrent(captured) && exportRequest.current === request;
    const original = version.name.split(/[\\/]/).pop() || "file";
    const dot = original.lastIndexOf(".");
    const defaultPath = dot > 0 ? `${original.slice(0, dot)}-v${version.versionNumber}${original.slice(dot)}` : `${original}-v${version.versionNumber}`;
    await action(async () => {
      setExportFailed(false); setExportPicking(true);
      try {
        const destination = await desktopApi.saveFile({ title: `导出副本 · ${versionLabel(version)}`, defaultPath });
        if (!current()) return;
        setExportPicking(false);
        if (!destination) return;
        await exportFileHistory(binding, object, version, destination);
        if (current()) setNotice(`已导出 ${versionLabel(version)} 的副本。`);
      } catch (failure) {
        if (current()) { setExportPicking(false); setExportFailed(true); setError(`导出失败：${failureMessage(failure)}。可重新选择位置后重试。`); }
      }
    });
  }
  const close = () => {
    // Do not let a late confirmation issue a write after dismissal.
    mounted.current = false;
    exportRequest.current++;
    generation.current++;
    onClose();
  };
  const latestArchive = page?.versions.find(version => version.versionNumber === comparison?.after.versionNumber);
  const differences = useMemo(() => comparison ? diffLines(comparison.before.text, comparison.after.text) : null, [comparison]);
  return <Dialog open title={`版本历史 · ${title}`} description="导出副本请选择工作区外的新文件名。最新归档与正在编辑的工作内容可能不同。恢复会保存为新版本，历史版本仍保留。" onClose={close} widthClassName="max-w-5xl" bodyClassName="overflow-hidden" layerClassName="z-40 file-versions"
    footer={<><Button type="button" variant="ghost" onClick={close}>关闭</Button><Button type="button" variant="ghost" disabled={busy || !selected?.contentHash} onClick={() => void exportCopy()}>{exportFailed ? "重试导出副本" : "导出副本"}</Button>{exportPicking || exportFailed ? <Button type="button" variant="ghost" onClick={cancelExport}>取消导出</Button> : null}{onPreviewVersion ? <Button type="button" variant="ghost" disabled={busy || !selected || !selected.contentHash} onClick={() => void action(async () => { if (selected) await onPreviewVersion(selected); })}>查看此版本</Button> : null}<Button type="button" variant="primary" disabled={busy || !selected || selected.isCurrent || !selected.contentHash || !page?.currentContentHash} onClick={() => void restore()}>{busy ? "处理中…" : "恢复此版本"}</Button></>}>
    {error ? <div className="mb-2 flex items-center gap-2"><p role="alert" className="break-words text-ui text-danger">{error}</p>
      <Button type="button" variant="ghost" size="sm" onClick={() => setError(null)}>关闭提示</Button></div> : null}
    {exportPicking ? <p role="status" className="mb-2 text-ui text-text-muted">正在选择副本保存位置…</p> : null}
    {notice ? <p role="status" className="mb-2 text-ui text-text-muted">{notice}</p> : null}
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" disabled={busy} onClick={() => { setRefresh(value => value + 1); }}>{!page && !loading ? "重试读取历史" : "重新读取历史"}</Button>
      {onRegisterCurrent ? <Button type="button" size="sm" variant="ghost" disabled={busy || !page} onClick={() => void action(async () => { if (!page) return; const captured = identity; const result = await onRegisterCurrent(page.currentVersionNumber); if (stillCurrent(captured) && result) { await onRestored?.(); setRefresh(value => value + 1); } })}>登记当前内容为新版本</Button> : null}
      {page && !page.currentContentHash ? <span className="text-ui text-text-soft">当前版本未经核验，请先登记当前内容。</span> : null}
    </div>
    <div className="file-versions__columns">
      <div className="file-versions__versions"><HomeSidebarList label="文件版本">
        {loading ? <p role="status" className="text-ui text-text-soft">正在读取历史…</p> : null}
        {page?.versions.length === 0 ? <p className="text-ui text-text-soft">没有可读版本。</p> : null}
        {page?.versions.map(version => <ChromeButton variant="layout" size="layout" type="button" key={version.id} disabled={busy} aria-label={`查看 ${versionLabel(version)}${version.isCurrent ? " · 最新归档" : ""}`} aria-pressed={version.id === selected?.id} className="file-versions__version" onClick={() => void read(version)}>
          <span className="break-words">{versionLabel(version)}{version.isCurrent ? " · 最新归档" : ""}</span><span className="text-ui text-text-soft">{formatDateTime(version.createdAt)}</span>{version.displayName ? <span className="break-words text-ui">{version.name}</span> : null}{!version.contentHash ? <span className="text-ui text-text-soft">未经核验</span> : null}
        </ChromeButton>)}
        {page?.nextCursor != null ? <Button type="button" size="sm" disabled={busy} onClick={() => void older()}>加载更早版本</Button> : null}
      </HomeSidebarList></div>
      <div className="file-versions__preview"><HomeSidebarList label="文件版本原文">
        {!selected ? <p className="text-ui text-text-soft">选择一个版本查看元数据与原文。</p> : <>
          <p className="break-words text-ui font-medium">{versionLabel(selected)}</p>
          <p className="text-ui text-text-soft">版本来源：{selected.origin ? ({ import: "导入", external: "外部登记", working: "工作内容归档", restore: "历史恢复", drop: "拖入更新", update: "文件更新" }[selected.origin] ?? "来源未知") : "来源未知"}</p>
          {selected.contentHash ? <details className="text-ui text-text-soft"><summary>文件校验信息</summary><p className="break-all">{selected.contentHash}</p></details>
            : <p className="text-ui text-text-soft">此版本尚未登记校验信息。</p>}
          {!textFile(selected) ? <p className="text-ui text-text-muted">{mimeType || "二进制文件"} · 此处仅查看归档版本元数据，不提供该版本原件的外部打开。</p> : null}
          {source ? <>
            <p className="text-ui text-text-soft">{source.byteLength} 字节 · 原文 {source.startChar}–{source.endChar} / {source.totalChars} 字符</p>
            {!source.complete ? <p className="text-ui text-text-muted">当前仅展示此归档的 {source.startChar}–{source.endChar} / {source.totalChars} 字符，尚未读取完整原文。</p> : null}
            <pre className="file-versions__text">{source.text}</pre>
            <p className="text-ui text-text-soft">比较选中归档与最新归档版本，不包含正在编辑的工作内容。</p>
            <div className="flex flex-wrap gap-2">{source.nextCursor ? <Button type="button" size="sm" disabled={busy} onClick={() => void read(selected, source.nextCursor)}>下一页原文</Button> : null}
              {!selected.isCurrent ? <Button type="button" size="sm" disabled={busy || !selected.contentHash || !page?.currentContentHash} onClick={() => void compare()}>与最新归档版本比较</Button> : null}</div>
          </> : null}
          {comparison && differences ? <div className="mt-3">
            <p className="mb-2 text-ui font-medium">{versionLabel(selected)} → 最新归档 {latestArchive ? versionLabel(latestArchive) : `v${comparison.after.versionNumber}`} · 完整文本行差异</p>
            {comparison.before.text === comparison.after.text ? <p className="text-ui text-text-muted">文本内容相同。</p> : null}
            {differences.map((part, index) => <div key={index}>{part.added || part.removed ? <p className="text-ui text-text-soft">{part.added ? "新增" : "删除"} {part.count} 行</p> : null}<pre className="file-versions__text" data-change={part.added ? "added" : part.removed ? "removed" : "context"} aria-label={part.added ? "新增行" : part.removed ? "删除行" : "未变化行"}>{part.value}</pre></div>)}
          </div> : null}
        </>}
      </HomeSidebarList></div>
    </div>
  </Dialog>;
}
