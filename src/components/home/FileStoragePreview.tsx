import { Button as LayoutButton } from "../../ui/shadcn/button";
import { desktopApi } from "../../services/desktopApi";
import { useFeedbackStore } from "../../state/feedback-store";
import { fileRecoveryError } from "./fileRecoveryError";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { fileStorageApi, type FileStorageReport } from "../../services/fileStorageApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { MoreHorizontal, RefreshCw, HardDrive, FolderOpen } from "lucide-react";
import { ActionContextMenu, Button, Dialog } from "../../ui/components";
import { HomeSidebarList } from "./HomeSidebarList";
import "./file-storage-preview.css";

interface Props {
  workspaceRoot?: string;
  rootPath?: string;
  projectId: number | null;
  navigationBinding?: AgentWorkspaceBinding;
  onRefresh?: () => void;
  refreshing?: boolean;
}
function bytes(value: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value.toLocaleString("zh-CN", { maximumFractionDigits: 1 })} ${units[index]}`;
}
function sameBinding(a: AgentWorkspaceBinding, b: AgentWorkspaceBinding) {
  return a.workspaceId === b.workspaceId && a.generation === b.generation;
}
function failure(error: unknown) {
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return String(error);
}
export function FileStoragePreview(props: Props) {
  const key = JSON.stringify([props.workspaceRoot, props.rootPath, props.projectId, props.navigationBinding?.workspaceId, props.navigationBinding?.generation]);
  return <StoragePreview key={key} {...props} />;
}
function StoragePreview({ workspaceRoot, rootPath, projectId, navigationBinding, onRefresh, refreshing }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const pushToast = useFeedbackStore(state => state.pushToast);
  const alive = useRef(true);
  const opening = useRef(false);
  const [openingFolder, setOpeningFolder] = useState(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function openFolder() {
    if (!alive.current || !rootPath || opening.current) return;
    opening.current = true;
    setOpeningFolder(true);
    try { await desktopApi.openFolder(rootPath); }
    catch (cause) {
      if (alive.current) pushToast({ tone: "error", title: "无法打开文件夹",
        detail: fileRecoveryError(cause, "请检查文件夹是否仍在原位置，然后重试。"),
        action: { label: "重试", onClick: () => void openFolder() } });
    } finally {
      opening.current = false;
      if (alive.current) setOpeningFolder(false);
    }
  }
  const [menu, setMenu] = useState<{x:number;y:number}>();
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<FileStorageReport>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    if (!open || !workspaceRoot) return;
    const token = ++request.current;
    let active = true;
    const current = () => active && request.current === token;
    setLoading(true); setReport(undefined); setError(undefined);
    void (async () => {
      const binding = await recordDocumentApi.bindingGet(workspaceRoot);
      if (!current()) return;
      if (navigationBinding && !sameBinding(binding, navigationBinding)) throw new Error("工作区已切换，请关闭后重新打开统计。");
      const result = await fileStorageApi.preview(binding, projectId);
      if (!current()) return;
      const latest = await recordDocumentApi.bindingGet(workspaceRoot);
      if (!current()) return;
      if (!sameBinding(binding, latest)) throw new Error("工作区已切换，请关闭后重新打开统计。");
      setReport(result);
    })().catch(cause => { if (current()) setError(failure(cause)); })
      .finally(() => { if (current()) setLoading(false); });
    return () => { active = false; };
  }, [open, refresh, workspaceRoot, projectId, navigationBinding?.workspaceId, navigationBinding?.generation]);
  function close() { request.current++; setOpen(false); requestAnimationFrame(() => trigger.current?.focus()); }
  return <>
    <LayoutButton variant="layout" size="layout" ref={trigger} type="button" aria-label="更多文件操作" title="更多文件操作"
      aria-haspopup="menu" aria-expanded={!!menu}
      onPointerDown={event => { if (menu) event.stopPropagation(); }}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu(menu ? undefined : { x: rect.right - 176, y: rect.bottom });
      }}>
      <MoreHorizontal size={16} aria-hidden="true" />
    </LayoutButton>
    {menu ? createPortal(
      <ActionContextMenu x={menu.x} y={menu.y} ariaLabel="更多文件操作"
        onClose={() => { setMenu(undefined); trigger.current?.focus({ preventScroll: true }); }}
        actions={[
          ...(onRefresh ? [{ label: refreshing ? "正在刷新…" : "刷新文件列表", icon: RefreshCw, disabled: refreshing, onSelect: onRefresh }] : []),
          ...(rootPath ? [{ label: openingFolder ? "正在打开文件夹…" : "打开文件夹", icon: FolderOpen, disabled: openingFolder, onSelect: () => void openFolder() }] : []),
          { label: "存储空间", icon: HardDrive, disabled: !workspaceRoot, onSelect: () => setOpen(true) },
        ]} />,
      document.body
    ) : null}
    {open ? <Dialog open title={`${projectId === null ? "工作区" : "项目"}文件 · 存储空间`} onClose={close} widthClassName="max-w-xl" bodyClassName="file-storage-preview__body overflow-hidden"
      footer={<><Button type="button" variant="ghost" disabled={loading} onClick={() => setRefresh(value => value + 1)}>{error ? "重试统计" : "刷新统计"}</Button><Button type="button" onClick={close}>关闭</Button></>}>
      <HomeSidebarList keyboardScroll label="文件空间与版本保留统计">
        <div className="file-storage-preview">
          {loading ? <p role="status">正在统计文件空间…</p> : null}
          {error ? <p role="alert" className="file-storage-preview__error">{error}</p> : null}
          {report ? <>
            <p>{report.documentCount} 个文件 · {report.versionCount} 个历史版本</p>
            <dl className="file-storage-preview__rows">
              <dt>原件</dt><dd>{bytes(report.originalBytes)}</dd>
              <dt>历史版本</dt><dd>{bytes(report.historyBytes)}</dd>
              <dt>未完成的编辑</dt><dd>{bytes(report.workingBytes)}</dd>
            </dl>
            <details><summary>查看统计详情</summary><dl className="file-storage-preview__rows">
              <dt>已去重的重复项</dt><dd>{report.sharedCount}</dd>
              <dt>缺失文件</dt><dd>{report.missingCount}</dd>
              <dt>不可用文件</dt><dd>{report.unavailableCount}</dd>
            </dl>
            <p className="file-storage-preview__note">同一物理文件只计算一次，优先计入原件。仅统计已登记的文件和工作副本正文，不含数据库索引等额外占用。</p>
            <p className="file-storage-preview__label">版本详情</p>
            <dl className="file-storage-preview__rows">
              <dt>最新版本</dt><dd>{report.currentCount}</dd>
              <dt>重要版本</dt><dd>{report.importantCount}</dd>
              <dt>已命名版本</dt><dd>{report.namedCount}</dd>
              <dt>已引用版本</dt><dd>{report.referencedCount}</dd>
              <dt>恢复所需版本</dt><dd>{report.recoveryCount}</dd>
              <dt>其他版本</dt><dd>{report.otherCount}</dd>
            </dl>
            <p className="file-storage-preview__note">保护原因可重叠，不能相加作为版本总数。其他版本同样保留。统计不会删除任何文件。</p></details>
          </> : null}
        </div>
      </HomeSidebarList>
    </Dialog> : null}
  </>;
}
