import { Button as LayoutButton } from "../../ui/shadcn/button";
import { isProjectDocument } from "../../lib/project-document";
import { CircleAlert, ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { fileOwnerScope, type ProjectDirectoryFile } from "../../lib/file-types";
import { fileRecoveryError } from "./fileRecoveryError";
import { projectFileApi } from "../../services/projectFileApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import type { ProjectSidebarDocumentItem } from "../layout/ProjectSidebar";
import FileVersions from "../document/FileVersions";
import { ProjectFileIdentityActions } from "../document/ProjectFileIdentityActions";
import { FileRecoveryWorking } from "./FileRecoveryWorking";
import { HomeSidebarList } from "./HomeSidebarList";
import { Button, Dialog } from "../../ui/components";
import "./file-recovery.css";

function relativePath(path: string, rootPath?: string) {
  const value = path.replaceAll("\\", "/");
  const root = rootPath?.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  return rootPath && value.startsWith(root) ? value.slice(root.length) : value;
}

export function FileRecoveryPanel({
  documents,
  workspaceRoot,
  projectId,
  rootPath,
  navigationBinding,
  onChanged,
}: {
  documents: ProjectSidebarDocumentItem[];
  workspaceRoot?: string;
  projectId: number | null;
  rootPath?: string;
  navigationBinding?: AgentWorkspaceBinding;
  onChanged: () => void;
}) {
  documents = documents.filter(item => isProjectDocument(item.name));
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number>();
  const item = documents.find((document) => document.id === selected);
  useEffect(() => {
    if (!item) setSelected(undefined);
    if (!documents.length) setOpen(false);
  }, [item, documents.length]);
  if (!documents.length) return null;
  const dialogTitle =
    item?.health === "changed"
      ? "文件有变化"
      : (item ? item.health === "missing" : documents.every((document) => document.health === "missing"))
        ? "找回文件"
        : "检查文件";
  const title = `有 ${documents.length} 个文件需要处理`;
  return (
    <>
      <LayoutButton variant="layout" size="layout"
        type="button"
        className="file-recovery__trigger"
        aria-label={title}
        title={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setSelected(documents.length === 1 ? documents[0].id : undefined);
          setOpen(true);
        }}
      >
        <CircleAlert size={16} aria-hidden="true" />
      </LayoutButton>
      {open ? (
        <Dialog
          open
          title={dialogTitle}
          onClose={() => setOpen(false)}
          widthClassName="max-w-xl"
          bodyClassName="file-recovery__dialog-body"
        >
          <HomeSidebarList keyboardScroll label={item ? "找回选中的文件" : "需要检查的文件"} searchKey={String(item?.id)}>
            {item ? (
              <div className="file-recovery__detail">
                {documents.length > 1 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    leadingIcon={<ChevronLeft size={14} />}
                    onClick={() => setSelected(undefined)}
                  >
                    返回列表
                  </Button>
                ) : null}
                <Recovery
                  key={JSON.stringify([workspaceRoot, projectId, item.id, navigationBinding])}
                  item={item}
                  navigationBinding={navigationBinding}
                  workspaceRoot={workspaceRoot}
                  projectId={projectId}
                  onChanged={onChanged}
                />
              </div>
            ) : (
              <ul className="file-recovery__list">
                {documents.map((document) => {
                  const state = document.health === "missing" ? "找不到文件" : "需要检查";
                  const path = relativePath(document.managedPath ?? "", rootPath);
                  return (
                    <li key={document.id}>
                      <LayoutButton variant="layout" size="layout"
                        type="button"
                        aria-label={`${document.name} · ${state}`}
                        onClick={() => setSelected(document.id)}
                      >
                        <FileText size={16} aria-hidden="true" />
                        <span>
                          <strong>{document.name}</strong>
                          {path && path !== document.name ? <small>{path}</small> : null}
                        </span>
                        <small>{state}</small>
                        <ChevronRight size={14} aria-hidden="true" />
                      </LayoutButton>
                    </li>
                  );
                })}
              </ul>
            )}
          </HomeSidebarList>
        </Dialog>
      ) : null}
    </>
  );
}
function Recovery({
  item,
  workspaceRoot,
  projectId,
  navigationBinding,
  onChanged,
}: {
  item: ProjectSidebarDocumentItem;
  navigationBinding?: AgentWorkspaceBinding;
  workspaceRoot?: string;
  projectId: number | null;
  onChanged: () => void;
}) {
  const [binding, setBinding] = useState<AgentWorkspaceBinding>();
  const [file, setFile] = useState<ProjectDirectoryFile>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(true);
  const [history, setHistory] = useState(false);
  const token = useRef(0);
  const object = binding
    ? { workspaceId: binding.workspaceId, scope: fileOwnerScope(projectId), kind: "file" as const, id: String(item.id) }
    : undefined;
  async function check() {
    const current = ++token.current;
    setBusy(true);
    setError("");
    setFile(undefined);
    setPending(true);
    try {
      if (!workspaceRoot) throw new Error("工作区信息尚未就绪，请稍后重试。");
      const next = await recordDocumentApi.bindingGet(workspaceRoot);
      if (current !== token.current) return;
      const expected = navigationBinding ?? binding;
      if (expected && (expected.workspaceId !== next.workspaceId || expected.generation !== next.generation)) {
        throw new Error("工作区已切换，请关闭此窗口并刷新文件列表。");
      }
      setBinding(next);
      const result = await projectFileApi.resolve(next, {
        workspaceId: next.workspaceId,
        scope: fileOwnerScope(projectId),
        kind: "file",
        id: String(item.id),
      });
      if (current !== token.current) return;
      setFile(result);
      if (result.state === "ready") onChanged();
    } catch (reason) {
      if (current === token.current) setError(fileRecoveryError(reason, "无法读取文件信息，请检查文件夹是否可用。"));
    } finally {
      if (current === token.current) setBusy(false);
    }
  }
  useEffect(() => {
    void check();
    return () => {
      token.current++;
    };
  }, []);
  async function restore() {
    if (!binding || !object || !file?.contentHash || busy) return;
    const current = ++token.current;
    setBusy(true);
    setError("");
    try {
      const result = await projectFileApi.recoverMissing(binding, object, file.versionNumber, file.contentHash);
      if (current !== token.current) return;
      setFile(result);
      if (result.state === "ready") onChanged();
      else throw new Error("没能恢复文件，请检查原来的文件夹是否可用。");
    } catch (reason) {
      if (current === token.current) setError(fileRecoveryError(reason, "无法恢复文件，请检查原位置是否已被占用。"));
    } finally {
      if (current === token.current) setBusy(false);
    }
  }
  return (
    <section aria-label={`${item.name}恢复操作`}>
      <header>
        <FileText size={18} aria-hidden="true" />
        <strong>{item.name}</strong>
      </header>
      {busy ? (
        <div role="status">
          正在处理…{" "}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              token.current++;
              setBusy(false);
              setFile(undefined);
            }}
          >
            停止等待
          </Button>
        </div>
      ) : null}
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <Button size="sm" variant="ghost" onClick={() => setError("")}>
            关闭提示
          </Button>
        </div>
      ) : null}
      {binding && object ? (
        <>
          {file && file.state !== "ready" && !busy ? (
            <FileRecoveryWorking
              inline
              missing={file.state === "missing"}
              binding={binding}
              object={object}
              onPendingChange={setPending}
              onRecovered={(next) => {
                ++token.current;
                setBusy(false);
                setFile(next);
                setError(next ? "" : "已保存到历史版本。暂时无法读取原文件，请重新检查。");
                onChanged();
              }}
            />
          ) : null}
          {file && !busy && (file.state === "ready" || !pending) && workspaceRoot ? (
            file.state === "ready" ? (
              <p role="status">文件已找回。</p>
            ) : (
              <ProjectFileIdentityActions
                workspaceRoot={workspaceRoot}
                projectId={projectId}
                fileId={item.id}
                visible
                embedded
                initialOpen
                initialFile={file}
                candidateBinding={binding}
                onRecovered={(_binding, _signal, result) => {
                  setFile(result);
                  onChanged();
                }}
                alternatives={
                  file.state === "missing" && file.contentHash ? (
                    <Button
                      variant="ghost"
                      title="把最后保存的版本放回原来的文件夹，不会覆盖已有文件"
                      onClick={() => void restore()}
                    >
                      恢复到原位置
                    </Button>
                  ) : null
                }
              />
            )
          ) : null}
          <div className="file-recovery__footer">
            {!busy && (!file || error) ? (
              <Button size="sm" onClick={() => void check()}>
                重新检查
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => setHistory(true)}>
              查看历史版本
            </Button>
          </div>
          {history ? (
            <FileVersions
              binding={binding}
              object={object}
              title={item.name}
              mimeType={item.mimeType}
              onClose={() => setHistory(false)}
              onRestored={onChanged}
            />
          ) : null}
        </>
      ) : !busy ? (
        <Button size="sm" onClick={() => void check()}>
          重新检查
        </Button>
      ) : null}
    </section>
  );
}
