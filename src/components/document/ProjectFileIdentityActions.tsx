import { fileOwnerScope, sameFileOwner } from "../../lib/file-types";
import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AgentObjectRef, AgentWorkspaceBinding } from "../../lib/agent-types";
import type { ProjectDirectoryFile } from "../../lib/file-types";
import { queryKeys } from "../../lib/queryKeys";
import { notifyProjectFilesChanged } from "../../lib/project-file-navigation";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { projectFileApi } from "../../services/projectFileApi";
import "./project-file-identity-actions.css";
import { HomeSidebarList } from "../home/HomeSidebarList";
import { Button } from "../../ui/components";
import type { FileLocationCandidate } from "../../services/projectFileApi";

export interface ProjectFileIdentityActionsProps {
  workspaceRoot: string;
  projectId: number | null;
  fileId: number;
  visible: boolean;
  initialOpen?: boolean;
  candidatePath?: string;
  candidateBinding?: AgentWorkspaceBinding;
  onChanged?: () => void;
  onRecovered?: (binding: AgentWorkspaceBinding, signal: AbortSignal, result: ProjectDirectoryFile) => void | Promise<void>;
}
interface Resolved { binding: AgentWorkspaceBinding; file: ProjectDirectoryFile }
type Action = "move" | "rename" | "location" | "replacement" | "registration";
const states = { ready: "位置已核对", missing: "文件缺失", ambiguous: "身份待确认", unavailable: "文件不可用" };
function message(error: unknown) {
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return String(error);
}
function sameObject(a: AgentObjectRef, b: AgentObjectRef) {
  return a.workspaceId === b.workspaceId && a.kind === "file" && a.id === b.id
    && sameFileOwner(a.scope, b.scope);
}

/** Location is metadata of this File, never a substitute for its stable identity. */
export function ProjectFileIdentityActions(props: ProjectFileIdentityActionsProps) {
  return <IdentityActions key={JSON.stringify([props.workspaceRoot, props.projectId, props.fileId, props.candidatePath, props.candidateBinding])} {...props} />;
}
function IdentityActions({ workspaceRoot, projectId, fileId, visible, initialOpen = false, candidatePath, candidateBinding, onChanged, onRecovered }: ProjectFileIdentityActionsProps) {
  const ownerLabel = projectId === null ? "工作区" : "项目";
  const client = useQueryClient();
  const panelId = useId();
  const confirmLocation = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(initialOpen);
  const [resolved, setResolved] = useState<Resolved>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState(candidatePath ?? "");
  const [name, setName] = useState("");
  const [replacementConfirmed, setReplacementConfirmed] = useState(false);
  const [candidates, setCandidates] = useState<FileLocationCandidate[]>([]);
  const [candidateStamp, setCandidateStamp] = useState<string>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchInterrupted, setSearchInterrupted] = useState(false);
  const [searchError, setSearchError] = useState<string>();
  const [pages, setPages] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [scanCounts, setScanCounts] = useState({ skipped: 0, claimed: 0 });
  const searchCursor = useRef<string | null>(null);
  const cursorLease = useRef<{ resolved: Resolved; cursor: string } | null>(null);
  const discardedCursors = useRef(new Set<string>());
  const request = useRef<AbortController | null>(null);
  const active = useRef(visible); active.current = visible;
  const callback = useRef(onChanged); callback.current = onChanged;
  const recovered = useRef(onRecovered); recovered.current = onRecovered;

  useEffect(() => {
    if (candidateStamp && !searchOpen) confirmLocation.current?.focus();
  }, [candidateStamp, searchOpen, target]);

  function discardCursor(lease = cursorLease.current) {
    if (!lease || discardedCursors.current.has(lease.cursor)) return;
    discardedCursors.current.add(lease.cursor);
    if (cursorLease.current?.cursor === lease.cursor) cursorLease.current = null;
    const { binding, file } = lease.resolved;
    void projectFileApi.locationCandidates(binding, file.object, file.versionNumber, file.contentHash!, lease.cursor, true).catch(failure => {
      if (active.current) setError(`释放查找失败：${message(failure)}`);
    });
  }

  function current(controller: AbortController) {
    return active.current && request.current === controller && !controller.signal.aborted;
  }
  function check(controller: AbortController) {
    if (!current(controller)) throw new DOMException("请求已失效", "AbortError");
  }
  async function checkBinding(controller: AbortController, binding: AgentWorkspaceBinding) {
    check(controller);
    const latest = await recordDocumentApi.bindingGet(workspaceRoot);
    check(controller);
    if (latest.workspaceId !== binding.workspaceId || latest.generation !== binding.generation) {
      setResolved(undefined);
      throw new Error("工作区代次已变化，请刷新核对后再操作。");
    }
  }
  function validate(file: ProjectDirectoryFile, object: AgentObjectRef) {
    if (!sameObject(file.object, object)) throw new Error("返回的文件身份或项目归属不符。");
  }
  async function changed(controller: AbortController, binding: AgentWorkspaceBinding) {
    check(controller);
    await Promise.all([
      client.invalidateQueries({ queryKey: projectId === null ? queryKeys.workspacePage : queryKeys.projectPage(projectId) }),
      client.invalidateQueries({ queryKey: queryKeys.documentVersions(fileId) }),
    ]);
    await checkBinding(controller, binding);
    notifyProjectFilesChanged(projectId, workspaceRoot);
    callback.current?.();
  }
  async function refresh() {
    if (!active.current || request.current) return;
    discardCursor();
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(undefined); setResolved(undefined); setReplacementConfirmed(false);
    if (candidateStamp) setTarget(candidatePath ?? "");
    setCandidateStamp(undefined); setCandidates([]); setSearchOpen(false); setSearchError(undefined); setPages(0); setNextCursor(null); setScanCounts({ skipped: 0, claimed: 0 });
    try {
      const binding = candidateBinding ?? await recordDocumentApi.bindingGet(workspaceRoot);
      if (candidateBinding) await checkBinding(controller, binding);
      check(controller);
      const object: AgentObjectRef = { workspaceId: binding.workspaceId, scope: fileOwnerScope(projectId), kind: "file", id: String(fileId) };
      const file = await projectFileApi.resolve(binding, object);
      check(controller); validate(file, object);
      await checkBinding(controller, binding);
      // Resolve can register newly confirmed external bytes as a new version.
      await changed(controller, binding);
      check(controller);
      setResolved({ binding, file });
      if (file.state === "ambiguous") setTarget(value => value || file.relativePath);
    } catch (failure) { if (current(controller)) setError(message(failure)); }
    finally { if (current(controller)) { request.current = null; setBusy(false); } }
  }
  function cancelWaiting() {
    request.current?.abort(); request.current = null;
    discardCursor();
    if (searching) { setNextCursor(null); setSearchInterrupted(true); }
    setBusy(false); setSearching(false);
  }
  async function findCandidates(cursor: string | null = null) {
    if (!resolved?.file.contentHash || request.current || !active.current) return;
    if (cursor === null) {
      discardCursor();
      setCandidates([]); setPages(0); setNextCursor(null); setScanCounts({ skipped: 0, claimed: 0 });
    }
    const { binding, file } = resolved;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setSearching(true); setSearchOpen(true); setSearchError(undefined);
    setSearchInterrupted(false);
    searchCursor.current = cursor;
    try {
      await checkBinding(controller, binding);
      const page = await projectFileApi.locationCandidates(binding, file.object, file.versionNumber, file.contentHash!, cursor);
      if (cursorLease.current?.cursor === cursor) cursorLease.current = null;
      const lease = page.nextCursor ? { resolved, cursor: page.nextCursor } : null;
      if (!current(controller)) { discardCursor(lease); return; }
      try { await checkBinding(controller, binding); }
      catch (failure) { discardCursor(lease); throw failure; }
      cursorLease.current = lease;
      setCandidates(previous => cursor === null ? page.candidates : [...previous, ...page.candidates]);
      setPages(previous => cursor === null ? 1 : previous + 1);
      setScanCounts(previous => ({ skipped: (cursor === null ? 0 : previous.skipped) + page.skipped, claimed: (cursor === null ? 0 : previous.claimed) + page.claimed }));
      setNextCursor(page.nextCursor);
    } catch (failure) { if (current(controller)) setSearchError(message(failure)); }
    finally { if (current(controller)) { request.current = null; setBusy(false); setSearching(false); } }
  }
  async function openCurrent() {
    if (!resolved || resolved.file.state !== "ready" || request.current || !active.current) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(undefined);
    try {
      await checkBinding(controller, resolved.binding);
      if (candidatePath && recovered.current) await recovered.current(resolved.binding, controller.signal, resolved.file);
      else await projectFileApi.openLocal(resolved.binding, resolved.file.object);
    } catch (failure) { if (current(controller)) setError(message(failure)); }
    finally { if (current(controller)) { request.current = null; setBusy(false); } }
  }
  useEffect(() => {
    active.current = visible;
    if (visible && open) void refresh();
    return () => { active.current = false; request.current?.abort(); request.current = null; discardCursor(); };
    // Identity changes remount the inner component; open/visible own its request lifetime.
  }, [visible, open]);

  async function perform(action: Action) {
    if (!active.current || !open || request.current || !resolved) return;
    if (action !== "registration" && !resolved.file.contentHash) return;
    if ((action === "replacement" || action === "registration") && !replacementConfirmed) return;
    const { binding, file } = resolved;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(undefined);
    try {
      await checkBinding(controller, binding);
      const args = [binding, file.object] as const;
      const cas = [file.versionNumber, file.contentHash!] as const;
      const result = action === "rename" ? await projectFileApi.rename(...args, name, ...cas)
        : action === "move" ? await projectFileApi.move(...args, target, ...cas)
        : await projectFileApi.reconcile(...args, action === "registration" ? file.relativePath : target, file.versionNumber, file.contentHash, action, ...(candidateStamp === undefined ? [] as [] : [candidateStamp] as [string]));
      check(controller); validate(result, file.object);
      await checkBinding(controller, binding);
      await changed(controller, binding);
      check(controller);
      setResolved({ binding, file: result });
      discardCursor(); setReplacementConfirmed(false); setCandidateStamp(undefined); setSearchOpen(false);
      // Unavailable is an actual failed registration, not a successful new version.
      if (result.state !== "ready") setError(result.reason ?? "文件核对未完成；未确认新版本。");
      else await recovered.current?.(binding, controller.signal, result);
    } catch (failure) { if (current(controller)) setError(message(failure)); }
    finally { if (current(controller)) { request.current = null; setBusy(false); } }
  }
  const file = resolved?.file;
  const canWrite = !busy && !!file?.contentHash;
  const needsConfirmation = file?.state === "ambiguous" || file?.state === "missing";
  return <section className="project-file-identity" hidden={!visible} aria-label="文件身份与位置">
    {!candidatePath ? <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => {
      request.current?.abort(); request.current = null; setBusy(false);
      discardCursor();
      setSearching(false); setSearchOpen(false); setCandidateStamp(undefined); setResolved(undefined); setError(undefined); setTarget(candidatePath ?? ""); setReplacementConfirmed(false); setOpen(value => !value);
    }}>文件位置</button> : null}
    {open && visible ? <div id={panelId} className="project-file-identity__panel project-file-identity__panel--location" role="region" aria-label="文件位置核对">
      <HomeSidebarList label="文件位置操作" keyboardScroll>
      <header><strong>文件位置</strong><button type="button" disabled={busy} onClick={() => void refresh()}>刷新核对</button></header>
      {busy ? <p role="status">{searching ? "正在查找候选文件…" : "正在核对文件…"}<Button size="sm" variant="ghost" onClick={cancelWaiting}>取消等待</Button></p> : null}
      {file && candidatePath && needsConfirmation ? <p>最近归档 {file.contentHash ? `v${file.versionNumber}` : "暂无"} · 历史版本和引用仍保留</p>
        : file ? <dl><dt>{ownerLabel}相对路径</dt><dd>{file.relativePath}</dd><dt>状态</dt><dd>{states[file.state]}</dd>
        {file.reason ? <><dt>原因</dt><dd>{file.reason}</dd></> : null}
        <dt>最新已登记版本</dt><dd>{file.contentHash ? `v${file.versionNumber}` : "尚未登记可核验的版本"}</dd></dl> : null}
      {!candidatePath || file?.state === "ready" ? <button type="button" disabled={busy || file?.state !== "ready"} onClick={() => void openCurrent()}>{candidatePath ? "打开已核对的文件" : "在本地打开当前文件"}</button> : null}
      {!candidatePath ? <p className="project-file-identity__hint">文件缺失或身份待确认时，已保留的历史版本和引用仍可读取。</p> : null}
      {file && !file.contentHash ? file.state === "ambiguous" ? <>
        <p>旧文件缺少已登记的内容校验信息。请确认当前位置的文件，登记后即可在应用内打开。</p>
        <label className="project-file-identity__confirmation"><input type="checkbox" checked={replacementConfirmed} disabled={busy} onChange={event => setReplacementConfirmed(event.target.checked)} />我确认当前位置的文件是要继续使用的文件：将当前内容登记为新版本，旧版本仍保留为未经核验的内容。</label>
        <button type="button" disabled={busy || !replacementConfirmed} onClick={() => void perform("registration")}>确认并登记当前文件</button>
      </> : <p>缺少已登记内容校验信息，暂不能移动或确认身份。读取失败或超出原生快照预算不会建立新版本。</p> : null}
      {file?.contentHash && ((file.state === "ready" && !candidatePath) || needsConfirmation) ? <>
        <label>{candidatePath ? `新位置（${ownerLabel}内）` : `同${ownerLabel}目标相对路径`}<input value={target} disabled={busy} placeholder="例如：资料/说明.md" onChange={event => { setTarget(event.target.value); setCandidateStamp(undefined); setReplacementConfirmed(false); }} /></label>
        {!candidatePath ? <p className="project-file-identity__hint">目标必须位于当前{ownerLabel}内。操作前会核对文件内容和版本。</p> : null}
        {file.state === "ready" ? <>
          <button type="button" disabled={!canWrite || !target.trim()} onClick={() => void perform("move")}>移动文件</button>
          <label>新文件名<input value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
          <button type="button" disabled={!canWrite || !name.trim()} onClick={() => void perform("rename")}>重命名文件</button>
        </> : <>
          <Button size="sm" disabled={busy} onClick={() => void findCandidates()}>查找候选文件</Button>
          {searchOpen ? <section className="project-file-identity__candidates" aria-label="候选文件">
            <header><strong>候选文件</strong><Button size="sm" variant="ghost" onClick={() => { if (searching) cancelWaiting(); discardCursor(); setSearchOpen(false); setSearchError(undefined); }}>关闭查找</Button></header>
            <p className="project-file-identity__hint">仅显示当前{ownerLabel}内未被占用的文件。按身份、同名或同类型同大小匹配。选中后还需确认。</p>
            <p role="status">已扫描 {pages} 页 · 跳过 {scanCounts.skipped} 项 · 已被其他文件登记 {scanCounts.claimed} 项</p>
            {candidates.length ? <ul className="project-file-identity__candidate-list">{candidates.map(candidate => <li key={candidate.relativePath}>
              <strong>{candidate.relativePath}</strong>
              <span>{candidate.sameIdentity ? "文件身份相同" : candidate.sameName ? "文件名相同" : "同类型且大小一致"} · {candidate.bytes.toLocaleString()} 字节 · {candidate.modifiedAtMs === null ? "修改时间未知" : new Date(candidate.modifiedAtMs).toLocaleString()}</span>
              <Button size="sm" disabled={busy} aria-label={`选择 ${candidate.relativePath}`} onClick={() => { discardCursor(); setSearchOpen(false); setError(undefined);
                setTarget(candidate.relativePath); setCandidateStamp(candidate.stamp); setReplacementConfirmed(false); }}>选择此路径</Button>
            </li>)}</ul> : pages > 0 ? <p>本次已扫描范围内没有候选文件。</p> : null}
            {nextCursor && !searchError ? <Button size="sm" disabled={busy} onClick={() => void findCandidates(nextCursor)}>继续查找</Button> : null}
            {searchInterrupted ? <p>查找已取消，可重新查找。</p> : pages > 0 && !nextCursor && !searching && !searchError ? <p>当前归属内查找已完成。</p> : null}
            {searchError ? <div role="alert"><p>{searchError}</p><Button size="sm" disabled={busy} onClick={() => void findCandidates(searchCursor.current)}>重试查找</Button><Button size="sm" variant="ghost" onClick={() => setSearchError(undefined)}>关闭查找错误</Button></div> : null}
          </section> : null}
          {candidateStamp ? <p role="status">待核对路径 <strong>{target}</strong></p> : null}
          <p>只改了位置或文件名时，系统会核对内容。内容一致才会关联。</p>
          <button ref={confirmLocation} type="button" disabled={!canWrite || !target.trim()} onClick={() => void perform("location")}>确认同一文件的新位置</button>
          <label className="project-file-identity__confirmation"><input type="checkbox" checked={replacementConfirmed} disabled={busy} onChange={event => setReplacementConfirmed(event.target.checked)} />我确认这是同一文件的修改稿，保留旧版本和原有引用。</label>
          <button type="button" disabled={!canWrite || !target.trim() || !replacementConfirmed} onClick={() => void perform("replacement")}>关联并保留为新版本</button>
        </>}
      </> : null}
      {error ? <div role="alert"><p>{error}</p><Button size="sm" variant="ghost" onClick={() => setError(undefined)}>关闭错误</Button></div> : null}
      </HomeSidebarList>
    </div> : null}
  </section>;
}
