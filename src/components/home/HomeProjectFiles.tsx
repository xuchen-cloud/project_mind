import { Button as LayoutButton } from "../../ui/shadcn/button";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { List, ListTree } from "lucide-react";
import type { FileBrowserScope } from "../../lib/file-types";
import { ProjectSidebar } from "../layout/ProjectSidebar";
import { ProjectDirectoryBrowser, useDirectoryVisibility, useProjectDirectoryListing } from "./ProjectDirectoryBrowser";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import type { WorkspaceStatusSnapshot } from "../../lib/types";
import { queryKeys } from "../../lib/queryKeys";
import { getErrorMessage } from "../../lib/errors";
import { useFileNavigationRefresh } from "./useFileNavigationRefresh";
import "./project-directory.css";
import { fileRelativePath, fileViewPreferences } from "./file-view-state";
import { FileStoragePreview } from "./FileStoragePreview";
import { FileRecoveryPanel } from "./FileRecoveryPanel";

type FilesProps = Pick<ComponentProps<typeof ProjectSidebar>, "documents" | "activeFileId"> & {
  activeRelativePath?: string | null;
  filter?: { query: string; tagId: number | null };
} & ({ fileScope: FileBrowserScope; project?: never } | { project: NonNullable<ComponentProps<typeof ProjectSidebar>["project"]>; fileScope?: never });

type DiscoveryScope = { projectId: number | null; rootPath: string; workspaceRoot?: string; tree: boolean };

function DiscoveryError({ message, retry }: { message: string; retry: () => void }) {
  const [dismissed, setDismissed] = useState(false);
  return dismissed ? <LayoutButton variant="layout" size="layout" type="button" onClick={() => { setDismissed(false); retry(); }}>重试发现文件</LayoutButton>
    : <p className="project-directory__message" role="alert">{message}<LayoutButton variant="layout" size="layout" type="button" onClick={retry}>重试发现文件</LayoutButton><LayoutButton variant="layout" size="layout" type="button" onClick={() => setDismissed(true)}>关闭发现错误</LayoutButton></p>;
}

function DirectoryDemandListing({ binding, ...scope }: DiscoveryScope & { binding?: AgentWorkspaceBinding }) {
  const directory = useProjectDirectoryListing({ ...scope, binding, relativePath: "", enabled: true });
  if (scope.tree) return null;
  return <>
    {directory.isFetching ? <p className="project-directory__message" role="status">正在发现文件…</p> : null}
    {directory.isError ? <DiscoveryError key={String(directory.error)} message={getErrorMessage(directory.error, "无法发现新增文件")} retry={() => void directory.refetch()} /> : null}
  </>;
}

/** Mounted only for a visible file panel; metadata remains independently usable. */
function VisibleDirectoryDemand({ binding: navigationBinding, ...scope }: DiscoveryScope & { binding?: AgentWorkspaceBinding }) {
  const [initialBinding, setBinding] = useState<AgentWorkspaceBinding>();
  const binding = navigationBinding ?? initialBinding;
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const bindingRequired = !!scope.workspaceRoot && "__TAURI_INTERNALS__" in window;
  useEffect(() => {
    if (!bindingRequired || !scope.workspaceRoot) return;
    let disposed = false;
    setError("");
    void recordDocumentApi.bindingGet(scope.workspaceRoot).then(value => {
      if (!disposed) setBinding(value);
    }).catch(reason => {
      if (!disposed) setError(getErrorMessage(reason, "无法开始文件发现"));
    });
    return () => { disposed = true; };
  }, [bindingRequired, scope.workspaceRoot, attempt]);
  if (bindingRequired && !binding) return scope.tree ? null : error
    ? <DiscoveryError key={error} message={error} retry={() => setAttempt(value => value + 1)} />
    : <p className="project-directory__message" role="status">正在发现文件…</p>;
  return <DirectoryDemandListing key={`${binding?.workspaceId}:${binding?.generation}`} {...scope} binding={binding} />;
}

/** Presentation changes never alter the files' real Workspace or Project owner. */
export function HomeProjectFiles({ filter, activeRelativePath, ...props }: FilesProps) {
  const scope = props.fileScope;
  const owner = scope ?? { projectId: props.project.id, rootPath: props.project.rootPath, name: props.project.name };
  const queryClient = useQueryClient();
  const workspaceRoot = scope?.workspaceRoot ?? queryClient.getQueryData<WorkspaceStatusSnapshot>(queryKeys.workspaceStatus)?.currentWorkspace?.rootPath;
  const element = useRef<HTMLDivElement>(null);
  const scopeKey = JSON.stringify([workspaceRoot, owner.rootPath, owner.projectId]);
  const memoryScope = JSON.stringify([workspaceRoot ?? owner.rootPath, owner.projectId]);
  const [view, setView] = useState(() => ({ scopeKey: memoryScope, tree: fileViewPreferences.read(memoryScope).tree }));
  const tree = view.scopeKey === memoryScope ? view.tree : fileViewPreferences.read(memoryScope).tree;
  const setTree = (change: (value: boolean) => boolean) => {
    const next = change(tree); fileViewPreferences.write(memoryScope, { tree: next }); setView({ scopeKey: memoryScope, tree: next });
  };
  const { enabled } = useDirectoryVisibility(element, scopeKey);
  const { refresh, manualRefresh, refreshing, error, dismissError, visibleDocuments, recoveryDocuments, binding } = useFileNavigationRefresh({
    projectId: owner.projectId, rootPath: owner.rootPath, workspaceRoot, enabled, documents: props.documents ?? [],
  });
  const currentRelative = activeRelativePath ?? fileRelativePath((props.documents ?? []).find(document => document.id === props.activeFileId)?.managedPath ?? "", owner.rootPath);
  const currentFileId = props.activeFileId ?? (currentRelative
    ? props.documents?.find(document => fileRelativePath(document.managedPath, owner.rootPath) === currentRelative)?.id
    : undefined);
  const label = tree ? "平铺展示" : "文件树展示";
  return <div ref={element} className="home-rail__files">
    {error ? <p className="project-directory__message" role="alert">{error}<LayoutButton variant="layout" size="layout" type="button" onClick={dismissError}>关闭刷新错误</LayoutButton></p> : null}
    {enabled ? <VisibleDirectoryDemand key={`discovery:${scopeKey}`} binding={binding} projectId={owner.projectId} rootPath={owner.rootPath} workspaceRoot={workspaceRoot} tree={tree} /> : null}
    <ProjectSidebar key={`sidebar:${scopeKey}`} {...props} activeFileId={currentFileId} fileBinding={binding} documents={visibleDocuments}
    fileFilter={filter}
    fileHeaderActions={<>
      <FileRecoveryPanel key={`recovery:${scopeKey}`} documents={recoveryDocuments} rootPath={owner.rootPath}
        navigationBinding={binding} workspaceRoot={workspaceRoot} projectId={owner.projectId} onChanged={() => void refresh()} />
      <LayoutButton variant="layout" size="layout" type="button" aria-label={label} title={label} onClick={() => setTree(value => !value)}>
        {tree ? <List size={16} /> : <ListTree size={16} />}
      </LayoutButton>
      <FileStoragePreview rootPath={owner.rootPath} workspaceRoot={workspaceRoot} projectId={owner.projectId} navigationBinding={binding}
        refreshing={refreshing} onRefresh={() => void manualRefresh()} />
    </>}
    fileContent={tree ? controls => <ProjectDirectoryBrowser binding={binding} fileMenu={controls} documents={controls.documents ?? visibleDocuments} filter={controls.filter ?? filter} activeRelativePath={currentRelative} key={owner.rootPath} rootPath={owner.rootPath} workspaceRoot={workspaceRoot} projectId={owner.projectId} /> : undefined}
    filesOnly resident onOpenProject={() => undefined} />
  </div>;
}
