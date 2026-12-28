import { Button as ChromeButton } from "../../ui/shadcn/button";
import { isProjectDocument, PROJECT_DOCUMENT_FORMATS } from "../../lib/project-document";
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
import { Button, TextField } from "../../ui/components";
import { desktopApi } from "../../services/desktopApi";
import { projectDirectoryApi } from "../../services/projectDirectoryApi";
import type { FileLocationCandidate, FileLocationCheck } from "../../services/projectFileApi";

export interface ProjectFileIdentityActionsProps {
  workspaceRoot: string;
  projectId: number | null;
  fileId: number;
  visible: boolean;
  initialOpen?: boolean;
  initialFile?: ProjectDirectoryFile;
  embedded?: boolean;
  alternatives?: React.ReactNode;
  candidatePath?: string;
  candidateBinding?: AgentWorkspaceBinding;
  onChanged?: () => void;
  onRecovered?: (binding: AgentWorkspaceBinding, signal: AbortSignal, result: ProjectDirectoryFile) => void | Promise<void>;
}
interface Resolved {
  binding: AgentWorkspaceBinding;
  file: ProjectDirectoryFile;
}
type Action = "move" | "rename" | "location" | "replacement" | "registration";
function message(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : "";
  if (code === "ownership_mismatch") return "这个文件已在其他位置使用，请另选一个文件。";
  if (code === "source_changed" || code === "hash_mismatch") return "文件内容又变了，请重新选择。";
  const detail = error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
  if (detail.includes("目录之外")) return "请先把文件放到当前文件夹里，再选择它。";
  if (detail.includes("100 MiB")) return "文件超过 100 MB，暂时无法保存版本。";
  if (code === "revision_conflict" && !/[一-龥]/.test(detail)) return "文件已更新，请重新检查。";
  return /[一-龥]/.test(detail) ? detail : "无法读取文件。请检查文件是否已移动或正被占用，再试一次。";
}
function sameObject(a: AgentObjectRef, b: AgentObjectRef) {
  return a.workspaceId === b.workspaceId && a.kind === "file" && a.id === b.id && sameFileOwner(a.scope, b.scope);
}

/** Location is metadata of this File, never a substitute for its stable identity. */
export function ProjectFileIdentityActions(props: ProjectFileIdentityActionsProps) {
  return (
    <IdentityActions
      key={JSON.stringify([
        props.workspaceRoot,
        props.projectId,
        props.fileId,
        props.candidatePath,
        props.candidateBinding,
        props.initialFile,
      ])}
      {...props}
    />
  );
}
function IdentityActions({
  workspaceRoot,
  projectId,
  fileId,
  visible,
  initialOpen = false,
  initialFile,
  embedded,
  alternatives,
  candidatePath,
  candidateBinding,
  onChanged,
  onRecovered,
}: ProjectFileIdentityActionsProps) {
  const ownerLabel = projectId === null ? "工作区" : "项目";
  const client = useQueryClient();
  const panelId = useId();
  const review = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(initialOpen);
  const [resolved, setResolved] = useState<Resolved>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState(candidatePath ?? "");
  const [name, setName] = useState("");
  const [selection, setSelection] = useState<FileLocationCheck>();
  const [candidates, setCandidates] = useState<FileLocationCandidate[]>([]);
  const [checking, setChecking] = useState(false);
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
  const active = useRef(visible);
  active.current = visible;
  const callback = useRef(onChanged);
  callback.current = onChanged;
  const recovered = useRef(onRecovered);
  recovered.current = onRecovered;

  useEffect(() => {
    if (selection) review.current?.focus();
  }, [selection]);

  function discardCursor(lease = cursorLease.current) {
    if (!lease || discardedCursors.current.has(lease.cursor)) return;
    discardedCursors.current.add(lease.cursor);
    if (cursorLease.current?.cursor === lease.cursor) cursorLease.current = null;
    const { binding, file } = lease.resolved;
    void projectFileApi
      .locationCandidates(binding, file.object, file.versionNumber, file.contentHash!, lease.cursor, true)
      .catch((failure) => {
        if (active.current) setError(`停止查找时出错。${message(failure)}`);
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
      throw new Error("工作区已切换，请重新打开文件。");
    }
  }
  function validate(file: ProjectDirectoryFile, object: AgentObjectRef) {
    if (!sameObject(file.object, object)) throw new Error("文件已不在原项目中，请重新打开。");
  }
  async function changed(controller: AbortController, binding: AgentWorkspaceBinding) {
    check(controller);
    await Promise.all([
      client.invalidateQueries({
        queryKey: projectId === null ? queryKeys.workspacePage : queryKeys.projectPage(projectId),
      }),
      client.invalidateQueries({ queryKey: queryKeys.documentVersions(fileId) }),
    ]);
    await checkBinding(controller, binding);
    notifyProjectFilesChanged(projectId, workspaceRoot);
    callback.current?.();
  }
  async function inspect(controller: AbortController, entry: Resolved, path: string, stamp?: string) {
    const { binding, file } = entry;
    if (!file.contentHash) return;
    setChecking(true);
    const result = await projectFileApi.checkLocation(
      binding,
      file.object,
      path,
      file.versionNumber,
      file.contentHash,
      stamp,
    );
    await checkBinding(controller, binding);
    if (result.relativePath !== path) throw new Error("文件位置已改变，请重新选择。");
    discardCursor();
    setSearchOpen(false);
    setSelection(result);
  }

  async function choose(candidate?: FileLocationCandidate) {
    if (!resolved || request.current || !active.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      await checkBinding(controller, resolved.binding);
      let path = candidate?.relativePath;
      if (!path) {
        const picked = await desktopApi.pickFile({ title: "选择要找回的文件" });
        if (!picked) return;
        if (!isProjectDocument(picked)) throw new Error(`仅支持 ${PROJECT_DOCUMENT_FORMATS}，请选择文档。`);
        await checkBinding(controller, resolved.binding);
        path = await projectDirectoryApi.resolveReference(projectId, picked);
        await checkBinding(controller, resolved.binding);
      }
      await inspect(controller, resolved, path, candidate?.stamp);
    } catch (failure) {
      if (current(controller)) setError(message(failure));
    } finally {
      if (current(controller)) {
        request.current = null;
        setBusy(false);
        setChecking(false);
      }
    }
  }

  async function refresh(initial?: ProjectDirectoryFile) {
    if (!active.current || request.current) return;
    discardCursor();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    setResolved(undefined);
    setSelection(undefined);
    setCandidates([]);
    setSearchOpen(false);
    setSearchError(undefined);
    setPages(0);
    setNextCursor(null);
    setScanCounts({ skipped: 0, claimed: 0 });
    try {
      const binding = candidateBinding ?? (await recordDocumentApi.bindingGet(workspaceRoot));
      if (candidateBinding) await checkBinding(controller, binding);
      check(controller);
      const object: AgentObjectRef = {
        workspaceId: binding.workspaceId,
        scope: fileOwnerScope(projectId),
        kind: "file",
        id: String(fileId),
      };
      const file = initial ?? (await projectFileApi.resolve(binding, object));
      check(controller);
      validate(file, object);
      await checkBinding(controller, binding);
      // Resolve can register newly confirmed external bytes as a new version.
      if (!initial && file.state === "ready") await changed(controller, binding);
      check(controller);
      setResolved({ binding, file });
      const path = candidatePath ?? (file.state === "ambiguous" ? file.relativePath : undefined);
      if (path && (file.state === "ambiguous" || file.state === "missing")) {
        await inspect(controller, { binding, file }, path);
      }
    } catch (failure) {
      if (current(controller)) setError(message(failure));
    } finally {
      if (current(controller)) {
        request.current = null;
        setBusy(false);
        setChecking(false);
      }
    }
  }
  function cancelWaiting() {
    request.current?.abort();
    request.current = null;
    discardCursor();
    if (searching) {
      setNextCursor(null);
      setSearchInterrupted(true);
    }
    setBusy(false);
    setSearching(false);
    setChecking(false);
  }
  async function findCandidates(cursor: string | null = null) {
    if (!resolved?.file.contentHash || request.current || !active.current) return;
    if (cursor === null) {
      discardCursor();
      setCandidates([]);
      setPages(0);
      setNextCursor(null);
      setScanCounts({ skipped: 0, claimed: 0 });
    }
    const { binding, file } = resolved;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setSearching(true);
    setSearchOpen(true);
    setSearchError(undefined);
    setSearchInterrupted(false);
    searchCursor.current = cursor;
    try {
      await checkBinding(controller, binding);
      const page = await projectFileApi.locationCandidates(
        binding,
        file.object,
        file.versionNumber,
        file.contentHash!,
        cursor,
      );
      if (cursorLease.current?.cursor === cursor) cursorLease.current = null;
      const lease = page.nextCursor ? { resolved, cursor: page.nextCursor } : null;
      if (!current(controller)) {
        discardCursor(lease);
        return;
      }
      try {
        await checkBinding(controller, binding);
      } catch (failure) {
        discardCursor(lease);
        throw failure;
      }
      cursorLease.current = lease;
      const supported = page.candidates.filter(item => isProjectDocument(item.relativePath));
      setCandidates(previous => cursor === null ? supported : [...previous, ...supported]);
      setPages((previous) => (cursor === null ? 1 : previous + 1));
      setScanCounts((previous) => ({
        skipped: (cursor === null ? 0 : previous.skipped) + page.skipped,
        claimed: (cursor === null ? 0 : previous.claimed) + page.claimed,
      }));
      setNextCursor(page.nextCursor);
    } catch (failure) {
      if (current(controller)) setSearchError(message(failure));
    } finally {
      if (current(controller)) {
        request.current = null;
        setBusy(false);
        setSearching(false);
      }
    }
  }
  async function openCurrent() {
    if (!resolved || resolved.file.state !== "ready" || request.current || !active.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      await checkBinding(controller, resolved.binding);
      if (compact && recovered.current) await recovered.current(resolved.binding, controller.signal, resolved.file);
      else await projectFileApi.openLocal(resolved.binding, resolved.file.object);
    } catch (failure) {
      if (current(controller)) setError(message(failure));
    } finally {
      if (current(controller)) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    active.current = visible;
    if (visible && open) void refresh(initialFile);
    return () => {
      active.current = false;
      request.current?.abort();
      request.current = null;
      discardCursor();
    };
    // Identity changes remount the inner component; open/visible own its request lifetime.
  }, [visible, open]);

  async function perform(action: Action) {
    if (!active.current || !open || request.current || !resolved) return;
    if (action !== "registration" && !resolved.file.contentHash) return;
    if (action === "replacement" || action === "location") {
      if (!selection || selection.sameContent !== (action === "location")) return;
    }
    const { binding, file } = resolved;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      await checkBinding(controller, binding);
      const args = [binding, file.object] as const;
      const cas = [file.versionNumber, file.contentHash!] as const;
      const result =
        action === "rename"
          ? await projectFileApi.rename(...args, name, ...cas)
          : action === "move"
            ? await projectFileApi.move(...args, target, ...cas)
            : action === "registration"
              ? await projectFileApi.reconcile(...args, file.relativePath, file.versionNumber, null, action)
              : await projectFileApi.reconcile(
                  ...args,
                  selection!.relativePath,
                  file.versionNumber,
                  file.contentHash,
                  action,
                  selection!.stamp,
                );
      check(controller);
      validate(result, file.object);
      await checkBinding(controller, binding);
      await changed(controller, binding);
      check(controller);
      setResolved({ binding, file: result });
      discardCursor();
      setSelection(undefined);
      setSearchOpen(false);
      // Unavailable is an actual failed registration, not a successful new version.
      if (result.state !== "ready") setError(result.reason ?? "暂时无法使用这个文件，请重试。");
      else await recovered.current?.(binding, controller.signal, result);
    } catch (failure) {
      if (!current(controller)) return;
      if (
        failure &&
        typeof failure === "object" &&
        "code" in failure &&
        (failure.code === "source_changed" || failure.code === "hash_mismatch" || failure.code === "revision_conflict")
      ) {
        setSelection(undefined);
      }
      setError(message(failure));
    } finally {
      if (current(controller)) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  const file = resolved?.file;
  const canLocate = file?.state === "ambiguous" || file?.state === "missing";
  const canWrite = !busy && !!file?.contentHash;
  const compact = initialOpen || !!initialFile;
  const content = (
    <>
      {file?.state === "ready" ? (
        <>
          <p className="project-file-identity__path">{file.relativePath}</p>
          {compact ? (
            <Button disabled={busy} onClick={() => void openCurrent()}>
              打开文件
            </Button>
          ) : (
            <>
              <div className="project-file-identity__actions">
                <span>v{file.versionNumber}</span>
                <Button disabled={busy} onClick={() => void openCurrent()}>
                  在本地打开当前文件
                </Button>
              </div>
              <label>
                移动到
                <TextField
                  aria-label={`同${ownerLabel}目标相对路径`}
                  value={target}
                  disabled={busy}
                  placeholder="资料/说明.md"
                  onChange={(e) => setTarget(e.target.value)}
                />
              </label>
              <Button disabled={!canWrite || !target.trim()} onClick={() => void perform("move")}>
                移动文件
              </Button>
              <label>
                新文件名
                <TextField value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
              </label>
              <Button disabled={!canWrite || !name.trim()} onClick={() => void perform("rename")}>
                重命名文件
              </Button>
            </>
          )}
        </>
      ) : null}
      {file && canLocate && selection ? (
        <>
          <p tabIndex={-1} ref={review} className="project-file-identity__title">
            {selection.sameContent ? "文件内容相同" : "这个文件的内容有变化"}
          </p>
          <dl className="project-file-identity__paths">
            {file.relativePath !== selection.relativePath ? (
              <>
                <dt>原位置</dt>
                <dd>{file.relativePath}</dd>
              </>
            ) : null}
            <dt>{file.relativePath === selection.relativePath ? "当前位置" : "新位置"}</dt>
            <dd>{selection.relativePath}</dd>
          </dl>
          <p>{selection.sameContent ? "只更新文件位置，历史版本不变。" : "之前的版本会保留，所选文件不会被改写。"}</p>
          <div className="project-file-identity__actions">
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void perform(selection.sameContent ? "location" : "replacement")}
            >
              {selection.sameContent ? "使用这个文件" : "保存为新版本"}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setSelection(undefined);
                setError(undefined);
              }}
            >
              重新选择
            </Button>
          </div>
        </>
      ) : file && canLocate && file.contentHash && !checking ? (
        <>
          {!searchOpen ? (
            <>
              <p className="project-file-identity__title">
                {file.state === "missing" ? "原位置找不到文件，可能已被移动或改名。" : "请重新选择要使用的文件"}
              </p>
              {!embedded || file.relativePath !== file.name ? (
                <p className="project-file-identity__path">{file.relativePath}</p>
              ) : null}
              <div className="project-file-identity__actions">
                <Button variant="primary" disabled={busy} onClick={() => void choose()}>
                  选择文件
                </Button>
                <Button disabled={busy} onClick={() => void findCandidates()}>
                  在{ownerLabel}中查找
                </Button>
                {!busy ? alternatives : null}
              </div>
            </>
          ) : (
            <section className="project-file-identity__results" aria-label="找到的文件">
              <header>
                <strong>可能是这些文件</strong>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (searching) cancelWaiting();
                    discardCursor();
                    setSearchOpen(false);
                    setSearchError(undefined);
                  }}
                >
                  关闭查找
                </Button>
              </header>
              {candidates.length ? (
                <ul>
                  {candidates.map((item) => (
                    <li key={item.relativePath}>
                      <ChromeButton variant="ghost" size="xs" data-editor-action="true"
                        type="button"
                        disabled={busy}
                        aria-label={`选择 ${item.relativePath}`}
                        onClick={() => void choose(item)}
                      >
                        <strong>{item.relativePath}</strong>
                        <span>
                          {item.modifiedAtMs === null ? "" : new Date(item.modifiedAtMs).toLocaleString() + " · "}
                          {item.bytes.toLocaleString()} 字节
                        </span>
                      </ChromeButton>
                    </li>
                  ))}
                </ul>
              ) : pages > 0 && !searching ? (
                <p>还没找到相似的文件。</p>
              ) : null}
              {scanCounts.skipped || scanCounts.claimed ? (
                <p className="project-file-identity__hint">
                  {[
                    scanCounts.skipped ? `${scanCounts.skipped} 个文件无法读取` : "",
                    scanCounts.claimed ? `${scanCounts.claimed} 个文件已在别处使用` : "",
                  ]
                    .filter(Boolean)
                    .join("，")}
                </p>
              ) : null}
              {searchError ? (
                <div role="alert">
                  <p>{searchError}</p>
                  <Button size="sm" disabled={busy} onClick={() => void findCandidates(searchCursor.current)}>
                    重试查找
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setSearchError(undefined)}>
                    关闭提示
                  </Button>
                </div>
              ) : null}
              {!searching ? (
                <div className="project-file-identity__actions">
                  {nextCursor && !searchError ? (
                    <Button size="sm" disabled={busy} onClick={() => void findCandidates(nextCursor)}>
                      继续查找
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void findCandidates()}>
                    {searchInterrupted ? "继续查找" : "重新查找"}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void choose()}>
                    选择文件
                  </Button>
                </div>
              ) : null}
            </section>
          )}
        </>
      ) : null}
      {file && !file.contentHash && file.state === "ambiguous" ? (
        <>
          <p className="project-file-identity__title">要使用当前位置的文件吗？</p>
          <p className="project-file-identity__path">{file.relativePath}</p>
          <p>无法比较以前的内容。继续后会保存当前文件，旧记录仍会保留。</p>
          <Button variant="primary" disabled={busy} onClick={() => void perform("registration")}>
            使用当前文件
          </Button>
        </>
      ) : null}
      {file && (file.state === "unavailable" || (file.state === "missing" && !file.contentHash)) ? (
        <>
          <p className="project-file-identity__title">暂时无法打开文件</p>
          <p>{file.reason ? message(file.reason) : "请检查文件位置和访问权限后重试。"}</p>
        </>
      ) : null}
      {busy ? (
        <div role="status" className="project-file-identity__actions">
          {searching ? "正在查找文件…" : checking ? "正在比较内容…" : "正在检查文件…"}
          <Button size="sm" variant="ghost" onClick={cancelWaiting}>
            取消等待
          </Button>
        </div>
      ) : null}
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <Button size="sm" variant="ghost" onClick={() => setError(undefined)}>
            关闭提示
          </Button>
        </div>
      ) : null}
      {!busy &&
      (!compact || !file || error || file.state === "unavailable" || (file.state === "missing" && !file.contentHash)) ? (
        <Button size="sm" variant="ghost" onClick={() => void refresh()}>
          重新检查
        </Button>
      ) : null}
    </>
  );
  return (
    <section className="project-file-identity" hidden={!visible} aria-label="文件位置">
      {!compact ? (
        <Button
          size="sm"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => {
            cancelWaiting();
            setSearchOpen(false);
            setSelection(undefined);
            setResolved(undefined);
            setError(undefined);
            setTarget("");
            setOpen((value) => !value);
          }}
        >
          文件位置
        </Button>
      ) : null}
      {open && visible ? (
        <div id={panelId} className="project-file-identity__panel" role="region" aria-label="找回文件">
          {embedded ? (
            content
          ) : (
            <HomeSidebarList label="文件位置操作" keyboardScroll>
              {content}
            </HomeSidebarList>
          )}
        </div>
      ) : null}
    </section>
  );
}
