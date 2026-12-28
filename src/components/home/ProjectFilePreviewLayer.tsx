import { Button as RetryButton } from "../../ui/components";
import { ProjectFileIdentityActions } from "../document/ProjectFileIdentityActions";
import type { ProjectDirectoryFile } from "../../lib/file-types";
import { fileOwnerScope, sameFileOwner } from "../../lib/file-types";
import type { AgentScope, AgentWorkspaceBinding } from "../../lib/agent-types";
import { useEffect, useState } from "react";
import { useProjectFileNavigation } from "../../lib/project-file-navigation";
import { getErrorMessage } from "../../lib/errors";
import { projectDirectoryApi } from "../../services/projectDirectoryApi";
import { FileRecoveryWorking } from "./FileRecoveryWorking";
import { Dialog } from "../../ui/components";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { projectFileApi } from "../../services/projectFileApi";
import { openProjectContent } from "../../services/projectContentApi";
import { getContentLayout } from "../../lib/project-content-layout";
import { useProjectContentStore } from "../../state/project-content-store";
import { resolveFixedFileLocator, validateInternalReferenceSourceRef } from "../../lib/internalReferences";

/** Shared main-app destination for Chat and trajectory file links. */
export function ProjectFilePreviewLayer({ currentProjectId, workspaceRoot }: { currentProjectId: number | null; workspaceRoot?: string }) {
  const request = useProjectFileNavigation(state => state.request);
  const close = useProjectFileNavigation(state => state.close);
  const [candidate, setCandidate] = useState<{ file: ProjectDirectoryFile; path: string; binding: AgentWorkspaceBinding; request: typeof request }>();
  const [pending, setPending] = useState<boolean>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    if (request && (request.projectId !== currentProjectId || request.workspaceRoot !== workspaceRoot)) close();
  }, [request, currentProjectId, workspaceRoot, close]);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setCandidate(undefined); setPending(undefined);
    if (!request || (request.projectId !== currentProjectId || request.workspaceRoot !== workspaceRoot)) return;
    void (async () => {
      if (!workspaceRoot) throw new Error("请先打开工作区");
      const binding = await recordDocumentApi.bindingGet(workspaceRoot);
      const source = request.sourceRef ? validateInternalReferenceSourceRef(request.sourceRef) : null;
      const canReadScope = (scope: AgentScope) => request.projectId === null
        || scope.kind === "project" && scope.projectId === request.projectId;
      if (source && (source.object.workspaceId !== binding.workspaceId || !canReadScope(source.object.scope))) throw new Error("文件引用不属于当前范围");
      const file = source ? await (async () => {
        const bytes = await projectFileApi.readBytes(binding, { object: source.object, versionNumber: source.fileVersion!, expectedContentHash: source.revision });
        if (bytes.object.id !== source.object.id || bytes.versionNumber !== source.fileVersion || bytes.contentHash !== source.revision) throw new Error("历史文件版本不符");
        return { object: source.object, name: bytes.name, state: "ready" as const, reason: null };
      })() : await (async () => {
        const normalized = request.path.replaceAll("\\", "/").replace(/^\.\//, "");
        const requestedPath = request.projectId === null && request.originSessionId && normalized.startsWith("files/") ? normalized.slice(6) : request.path;
        const path = await projectDirectoryApi.resolveReference(request.projectId, requestedPath);
        controller.signal.throwIfAborted();
        const registered = await projectFileApi.register(binding, request.projectId, path);
        controller.signal.throwIfAborted();
        const relocation = registered.state === "ambiguous" && registered.relativePath !== path;
        const reusedPath = registered.state === "missing" && registered.relativePath === path && !!registered.contentHash;
        const conflicted = registered.state === "ambiguous" && registered.relativePath === path && !!registered.contentHash;
        if ((relocation || reusedPath || conflicted)
          && registered.object.workspaceId === binding.workspaceId && registered.object.kind === "file"
          && sameFileOwner(registered.object.scope, fileOwnerScope(request.projectId))) {
          setCandidate({ file: registered, path, binding, request });
          if (!conflicted) setPending(false);
          return null;
        }
        return registered;
      })();
      if (!file || controller.signal.aborted) return;
      if (file.state !== "ready") throw new Error(file.reason ?? "暂时无法打开文件，请重新检查。");
      const targetProjectId = file.object.scope.kind === "project" ? file.object.scope.projectId : null;
      const layout = getContentLayout(useProjectContentStore.getState(), { workspaceId: binding.workspaceId, projectId: targetProjectId });
      const origin = targetProjectId === request.projectId && layout.tabs.find(tab => tab.object.kind === "session" && String(tab.object.id) === request.originSessionId);
      const originPane = origin && layout.panes.find(pane => pane.tabIds.includes(origin.id));
      const otherPane = originPane && layout.panes.length === 2 ? layout.panes.find(pane => pane.id !== originPane.id)?.id : undefined;
      await openProjectContent({ workspaceRoot, projectId: targetProjectId, object: { kind: "file", id: file.object.id, title: file.name },
        ...(otherPane ? { paneId: otherPane } : {}),
        ...(source ? { view: { versionNumber: source.fileVersion!, line: undefined, page: undefined, sourceLocator: undefined, ...resolveFixedFileLocator(source) } }
          : request.line ? { view: { line: request.line } } : {}), signal: controller.signal, expectedBinding: binding });
      close();
    })().catch(cause => { if (!controller.signal.aborted) setError(getErrorMessage(cause, "无法打开文件")); });
    return () => controller.abort();
  }, [request, currentProjectId, workspaceRoot, close, attempt]);
  if (!request || (request.projectId !== currentProjectId || request.workspaceRoot !== workspaceRoot)) return null;
  return <Dialog open title={candidate ? "打开文件" : request.projectId === null ? "工作区文件" : "项目文件"} onClose={close}>
    {candidate?.request === request && workspaceRoot && !error ? <>
      {candidate.file.state === "ambiguous" && candidate.file.relativePath === candidate.path ?
        <FileRecoveryWorking inline binding={candidate.binding} object={candidate.file.object} onPendingChange={setPending}
          onRecovered={() => setAttempt(value => value + 1)} /> : null}
      {pending === false ? <ProjectFileIdentityActions workspaceRoot={workspaceRoot} projectId={request.projectId} fileId={Number(candidate.file.object.id)} visible initialOpen candidatePath={candidate.path} candidateBinding={candidate.binding}
        onRecovered={async (binding, signal, result) => {
          await openProjectContent({ workspaceRoot, projectId: request.projectId,
            object: { kind: "file", id: result.object.id, title: result.name }, expectedBinding: binding, signal,
            ...(request.line ? { view: { line: request.line } } : {}) });
          if (!signal.aborted) close();
        }} /> : null}
    </> : error ? <>
      <p role="alert" className="break-words">{error}</p>
      <RetryButton variant="secondary" size="sm" type="button" onClick={() => setAttempt(value => value + 1)}>重试打开</RetryButton>
    </> : <p role="status">正在定位文件…</p>}
  </Dialog>;
}
