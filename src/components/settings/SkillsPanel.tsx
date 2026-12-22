import { SettingsSelect } from "./SettingsSelect";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";

import { getErrorMessage } from "../../lib/errors";
import { parseRouteId } from "../../lib/formatters";
import { queryKeys } from "../../lib/queryKeys";
import { desktopApi } from "../../services/desktopApi";
import { projectMindApi } from "../../services/projectMindApi";
import { skillsApi, type DiscoveredSkill, type SkillAction, type SkillCatalog } from "../../services/skillsApi";
import { Button, Dialog, SectionHeader, StatusBadge } from "../../ui/components";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "../home/home.css";
import "./skills.css";

export function SkillsPanel({ open }: { open: boolean }) {
  const params = useParams();
  const projectId = parseRouteId(params.projectId);
  const workspace = useQuery({
    queryKey: queryKeys.workspaceStatus,
    queryFn: projectMindApi.workspaceStatusGet,
    enabled: open,
  });
  const root = workspace.data?.currentWorkspace?.rootPath ?? null;

  if (!open) return null;
  if (workspace.isPending) return <p role="status">正在读取使用范围…</p>;
  if (workspace.isError && !workspace.data) return <div role="alert">
    <p>{getErrorMessage(workspace.error, "加载工作区失败")}</p>
    <Button size="sm" variant="secondary" onClick={() => void workspace.refetch()}>重试</Button>
  </div>;

  return <>
    {workspace.isError ? <div role="alert"><p>{getErrorMessage(workspace.error, "加载工作区失败")}</p><Button size="sm" onClick={() => void workspace.refetch()}>重试加载工作区</Button></div> : null}
    <SkillsScope key={JSON.stringify([root, projectId])} root={root} initialProjectId={projectId} workspaceRevision={workspace.dataUpdatedAt} />
  </>;
}

function SkillsScope({ root, initialProjectId, workspaceRevision }: { root: string | null; initialProjectId: number | null; workspaceRevision: number }) {
  const [projectId, setProjectId] = useState(initialProjectId);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const projects = useQuery({
    queryKey: ["projects", "skills", root],
    queryFn: () => projectMindApi.projectsList(),
    enabled: root !== null,
  });
  const items = projects.data ?? [];

  return <div className="settings-stack">
    <SectionHeader title="助手技能" description="技能为助手提供处理特定任务的步骤和工具。启用后，助手可在对话中按任务需要调用。"
      actions={<Button size="sm" variant="secondary" disabled={busy} onClick={() => setAttempt(value => value + 1)}>刷新</Button>} />
    {root !== null ? <div className="space-y-2">
      <label className="settings-row text-body font-medium text-text">
        <span>使用范围</span>
        <SettingsSelect label="使用范围" value={String(projectId ?? "")}
          onChange={value => { setProjectId(value === "" ? null : Number(value)); setAttempt(0); setBusy(false); }}
          options={[{value:"",label:"工作区"}, ...(projectId !== null && !items.some(project => project.id === projectId) ? [{value:String(projectId),label:"当前项目 #" + projectId}] : []), ...items.map(project => ({value:String(project.id),label:project.name}))]} />
      </label>
      {projects.isError ? <div role="alert" className="text-ui text-text-muted">
        <p>{getErrorMessage(projects.error, "加载项目列表失败")}</p>
        <Button size="sm" variant="ghost" onClick={() => void projects.refetch()}>重试加载项目</Button>
      </div> : null}
    </div> : <p className="text-ui text-text-muted">当前使用独立工作区的技能包。</p>}
    <SkillsCatalog key={JSON.stringify(projectId)} root={root} projectId={projectId} workspaceRevision={workspaceRevision} refreshToken={attempt} busy={busy} setBusy={setBusy} />
  </div>;
}

function SkillsCatalog({ root, projectId, workspaceRevision, refreshToken, busy, setBusy }: { root: string | null; projectId: number | null; workspaceRevision: number; refreshToken: number; busy: boolean; setBusy: (value: boolean) => void }) {
  const queryClient = useQueryClient();
  const catalogKey = ["agent", "skills", root, projectId] as const;
  const [attempt, setAttempt] = useState(0);
  const [openError, setOpenError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState("");
  const [manageError, setManageError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DiscoveredSkill | null>(null);
  const generation = useRef(0);
  const openOperation = useRef(0);
  const previousRefresh = useRef([workspaceRevision, refreshToken, attempt]);
  const catalogQuery = useQuery({
    queryKey: catalogKey,
    queryFn: async ({ signal }) => {
      const requestId = crypto.randomUUID();
      const cancel = () => { void skillsApi.cancel(requestId).catch(() => {}); };
      signal.addEventListener("abort", cancel, { once: true });
      try { return await skillsApi.list(projectId, { requestId, refresh: refreshToken > 0 || attempt > 0 }); }
      finally { signal.removeEventListener("abort", cancel); }
    },
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const catalog = catalogQuery.data;
  const [diagnosticCopied, setDiagnosticCopied] = useState(false);
  const lastSuccess = catalogQuery.dataUpdatedAt ? new Date(catalogQuery.dataUpdatedAt).toLocaleString() : null;
  const error = catalogQuery.error ? getErrorMessage(catalogQuery.error, "读取技能包失败") : null;
  const diagnostic = safeSkillsDiagnostic(error);
  const displayError = error?.split("\nMIND_SKILLS_DIAGNOSTIC:")[0];
  function setCatalog(value: SkillCatalog) { queryClient.setQueryData(catalogKey, value); }

  useLayoutEffect(() => () => { generation.current++; }, []);
  useEffect(() => {
    if (busy) return;
    const next = [workspaceRevision, refreshToken, attempt];
    if (next.some((value, index) => value !== previousRefresh.current[index])) {
      previousRefresh.current = next;
      let cancelled = false;
      // An explicit refresh replaces even an initial discovery with no cached data.
      void queryClient.cancelQueries({ queryKey: catalogKey }).then(() => {
        if (!cancelled) void catalogQuery.refetch();
      });
      return () => { cancelled = true; };
    }
  }, [workspaceRevision, refreshToken, attempt, busy, queryClient, catalogQuery.refetch]);

  async function openPath(path: string, folder: boolean) {
    const current = generation.current;
    const operation = ++openOperation.current;
    setOpenError(null);
    try {
      if (folder) await desktopApi.openFolder(path);
      else await desktopApi.openFile(path);
    } catch (reason) {
      if (generation.current === current && openOperation.current === operation) setOpenError(getErrorMessage(reason, "打开失败"));
    }
  }

  async function manage(skill: DiscoveredSkill, action: SkillAction) {
    if (skill.entryPath === null || busy || catalogQuery.isError) return;
    const current = generation.current;
    setBusy(true);
    setActionNotice("");
    setManageError(null);
    try {
      await queryClient.cancelQueries({ queryKey: catalogKey });
      if (generation.current !== current) return;
      const result = await skillsApi.manage(projectId, skill.entryPath, action);
      if (generation.current === current) {
        setCatalog(result);
        setActionNotice(`已${action === "enable" ? "启用" : action === "disable" ? "禁用" : "删除"}「${skill.name}」`);
        setDeleting(null);
      }
    } catch (reason) {
      if (generation.current === current) setManageError(getErrorMessage(reason, "管理技能包失败"));
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }

  async function importSkill() {
    if (busy || catalogQuery.isError) return;
    const current = generation.current;
    setBusy(true);
    setActionNotice("");
    setManageError(null);
    try {
      await queryClient.cancelQueries({ queryKey: catalogKey });
      if (generation.current !== current) return;
      const archive = await desktopApi.pickFile({ title: "导入技能包", filters: [{ name: "技能包压缩包", extensions: ["zip", "skill"] }] });
      if (archive && generation.current === current) {
        const result = await skillsApi.import(projectId, archive);
        if (generation.current === current) { setCatalog(result); setActionNotice("技能包已导入"); }
      }
    } catch (reason) {
      if (generation.current === current) setManageError(getErrorMessage(reason, "导入技能包失败"));
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }

  if (error && !catalog) return <div role="alert" className="space-y-2 text-ui text-text-muted">
    <p>{displayError}{catalog && lastSuccess ? `（上次成功刷新：${lastSuccess}；列表只读）` : ""}</p>
    <Button size="sm" variant="secondary" onClick={() => setAttempt(value => value + 1)}>重试</Button>
  </div>;
  if (!catalog) return <p role="status" className="text-ui text-text-muted">正在读取技能包…</p>;

  const skills = [...catalog.skills].sort((a, b) => Number(b.source === "bundled") - Number(a.source === "bundled"));

  return <div className="space-y-4">
    {catalogQuery.isFetching ? <p role="status" className="text-ui text-text-muted">正在刷新技能包…</p> : null}
    {error ? <div role="alert" className="space-y-2 text-ui text-text-muted"><p>{displayError}{catalog && lastSuccess ? `（上次成功刷新：${lastSuccess}；列表只读）` : ""}</p><Button size="sm" disabled={busy || catalogQuery.isFetching} onClick={() => setAttempt(value => value + 1)}>重试</Button>{diagnostic ? <Button size="sm" onClick={() => { void navigator.clipboard.writeText(diagnostic).then(() => setDiagnosticCopied(true), () => setDiagnosticCopied(false)); }}>{diagnosticCopied ? "已复制诊断" : "复制诊断"}</Button> : null}</div> : null}
    <div className="flex items-start justify-between gap-3">
      <div><h3 className="text-body font-medium text-text">可用技能</h3><p className="text-ui text-text-muted">启用或禁用后立即生效。支持导入 ZIP 或 .skill 技能包。</p></div>
      <Button size="sm" variant="secondary" disabled={busy || !catalog.complete || catalogQuery.isError} onClick={() => void importSkill()}>导入技能包</Button>
    </div>
    <p role="status" className="text-ui text-text-muted">
      {catalog.complete ? `共 ${catalog.skills.length} 个技能包` : "读取尚未完成，当前列表可能不完整。可刷新重试。"}
    </p>
    {actionNotice && <p role="status" className="text-ui text-success">{actionNotice}</p>}
    {openError ? <p role="alert" className="text-body text-danger">{openError}</p> : null}
    {manageError && !deleting ? <p role="alert" className="text-body text-danger">{manageError}</p> : null}
    {catalog.skills.length === 0 ? <p className="text-ui text-text-muted">此范围暂无技能。导入技能包后，助手即可在对话中使用。</p> : <div className="skills-scroll"><HomeSidebarList label="技能包列表"><ul className="divide-y divide-border">
      {skills.map((skill, index) => <li key={`${skill.source}:${skill.path}:${skill.name}:${index}`} className="space-y-2 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 break-words text-body font-medium text-text">{skill.name}</h3>
              {skill.source === "bundled" ? <StatusBadge tone="accent" className="shrink-0">内置</StatusBadge> : null}
              {skill.disabled ? <StatusBadge className="shrink-0">已禁用</StatusBadge> : null}
            </div>
            <p className="break-words text-ui text-text-muted">{skill.description}</p>
          </div>
          {skill.entryPath !== null ? <Button size="sm" variant="ghost" disabled={busy || !catalog.complete || catalogQuery.isError} aria-label={`${skill.disabled ? "启用" : "禁用"} ${skill.name}`} onClick={() => void manage(skill, skill.disabled ? "enable" : "disable")}>{skill.disabled ? "启用" : "禁用"}</Button> : null}
        </div>
        <div className="skills-item-actions">
        <details className="settings-disclosure skills-item-details"><summary>详情与管理</summary><div className="flex flex-wrap items-center gap-2">
        {skill.source !== "bundled" ? <p className="break-all text-ui text-text-muted">来源：<span>{skillSourceLabel(skill.source)}</span></p> : null}
        {skill.path !== null ? <p className="basis-full break-all text-caption text-text-soft">{skill.path}</p> : null}
          {skill.directory !== null ? <Button size="sm" variant="ghost" aria-label={`打开 ${skill.name} 目录`} onClick={() => { if (skill.directory !== null) void openPath(skill.directory, true); }}>打开目录</Button> : null}
          {skill.path !== null ? <Button size="sm" variant="ghost" aria-label={`打开 ${skill.name}`} onClick={() => { if (skill.path !== null) void openPath(skill.path, false); }}>打开文件</Button> : null}
          {skill.canDelete ? <Button size="sm" variant="danger" disabled={busy || !catalog.complete || catalogQuery.isError} aria-label={`删除 ${skill.name}`} onClick={() => { setManageError(null); setDeleting(skill); }}>删除</Button> : null}
        </div></details></div>
      </li>)}
    </ul></HomeSidebarList></div>}
    {catalog.directories.length > 0 ? <details className="settings-disclosure"><summary>高级设置 · 技能文件位置</summary><div className="settings-block">
      <p className="text-ui text-text-muted">供手动安装或排查问题时使用。</p>
      <div className="skills-scroll skills-scroll--directories"><HomeSidebarList label="技能目录"><ul className="space-y-2">{catalog.directories.map(path => <li key={path} className="flex items-start justify-between gap-3">
        <span className="min-w-0 break-all text-ui text-text-muted">{path}</span>
        <Button size="sm" variant="ghost" className="shrink-0" aria-label={`打开目录 ${path}`} onClick={() => void openPath(path, true)}>打开目录</Button>
      </li>)}</ul></HomeSidebarList></div>
    </div></details> : null}
    <Dialog bodyClassName="settings-form-body" open={deleting !== null} title={`删除 ${deleting?.name ?? "技能包"}？`}
      description="将删除此技能包及其附带的脚本和资源，无法在应用中撤销。符号链接只移除链接。"
      layerClassName="z-50" onClose={() => { if (!busy) { setDeleting(null); setManageError(null); } }}
      footer={<>
        <Button size="sm" disabled={busy} onClick={() => { setDeleting(null); setManageError(null); }}>取消</Button>
        <Button size="sm" variant="danger" disabled={busy} onClick={() => { if (deleting) void manage(deleting, "delete"); }}>{busy ? "正在删除…" : "确认删除"}</Button>
      </>}>
      <p className="break-all text-ui text-text-muted">{deleting?.entryPath}</p>
      {manageError ? <p role="alert" className="mt-3 text-body text-danger">{manageError}</p> : null}
    </Dialog>
  </div>;
}

function skillSourceLabel(source: string): string {
  switch (source) {
    case "project-dsh":
    case "project-agents": return "项目";
    case "user-dsh":
    case "user-agents": return "用户";
    case "runtime": return "运行时";
    default: return source;
  }
}

export function safeSkillsDiagnostic(error: string | null): string | null {
  const encoded = error?.split("\nMIND_SKILLS_DIAGNOSTIC:")[1];
  if (!encoded) return null;
  try {
    const value = JSON.parse(encoded);
    if (!["RESOURCE_MISSING", "SCRIPT_SYNTAX", "ACCESS_DENIED", "EMPTY_RESPONSE", "RUNTIME_ERROR"].includes(value.category) || value.stage !== "await-response" ||
      !/^\d+\.\d+\.\d+$/.test(value.appVersion) || !["windows", "macos", "linux"].includes(value.os) || !/^(signal|-?\d+)$/.test(value.processStatus) ||
      !Number.isSafeInteger(value.elapsedMs) || value.elapsedMs < 0 || !/^[a-f0-9]{16}$/.test(value.requestId)) return null;
    return JSON.stringify({ category:value.category, stage:value.stage, appVersion:value.appVersion, os:value.os, processStatus:value.processStatus, elapsedMs:value.elapsedMs, requestId:value.requestId }, null, 2);
  } catch { return null; }
}
