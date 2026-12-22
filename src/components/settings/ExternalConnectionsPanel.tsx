import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { ProjectListItem } from "../../lib/types";
import type { ExternalConnectionsStatus } from "../../lib/external-connections-types";
import { queryKeys } from "../../lib/queryKeys";
import { externalConnectionsApi } from "../../services/externalConnectionsApi";
import { projectMindApi } from "../../services/projectMindApi";
import { Button, SectionHeader, StatusBadge, TextField } from "../../ui/components";
import "../home/home.css";
import { CliInstallation } from "./CliInstallation";
import { useSettingsDraft } from "./useSettingsDraft";
import { SettingsSelect } from "./SettingsSelect";

type ConnectionScope = "workspace" | "project";
type ConnectionMode = "collaborate" | "read_only";
type ContactAccess = "none" | "read" | "write";
const COLLABORATE_OPERATIONS = ["content.create", "record.patch", "record.restore", "todo.update", "file.update", "file.restore", "operation.undo"];
function shellQuote(value: string, shell: ExternalConnectionsStatus["cliShell"]) {
  // PowerShell recognizes typographic apostrophes as quote delimiters too.
  return shell === "powershell"
    ? `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, quote => quote + quote)}'`
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

const WRITE_PERMISSION_OPTIONS = [
  { value: "schedule.manage", label: "管理定时任务（可让 AI 操作整个工作区）" },
  { value: "content.create", label: "创建记录、待办和文件" },
  { value: "record.patch", label: "修改 记录 正文" },
  { value: "record.restore", label: "恢复 记录 历史版本" },
  { value: "todo.update", label: "修改待办（包括子行动）" },
  { value: "file.update", label: "修改文件内容" },
  { value: "file.restore", label: "恢复文件历史版本" },
  { value: "operation.undo", label: "撤销此连接自己的更改" },
] as const;

function grantPermissions(operations: string[]) {
  const writeOperations = operations.filter((operation) => operation !== "contact.write" && !/\.(?:read|get|list|search)$/u.test(operation));
  const labels = writeOperations.map((operation) =>
    operation === "operation.restore_created"
      ? "撤销此连接自己的更改"
      : WRITE_PERMISSION_OPTIONS.find((option) => option.value === operation)?.label ?? "其他写入权限",
  );
  const content = writeOperations.length === 0 ? "正文只读" : `可读取和修改：${[...new Set(labels)].join("、")}`;
  const contacts = operations.includes("contact.write") ? "读写（整个工作区共享）" : operations.includes("contact.read") ? "读取（整个工作区共享）" : "未授权";
  return `${content}；通讯录：${contacts}`;
}

export function ExternalConnectionsPanel({ open }: { open: boolean }) {
  const workspaceQuery = useQuery({
    queryKey: queryKeys.workspaceStatus,
    queryFn: projectMindApi.workspaceStatusGet,
    enabled: open,
  });
  const workspacePath = workspaceQuery.data?.currentWorkspace?.rootPath ?? null;
  const [status, setStatus] = useState<ExternalConnectionsStatus | null>(null);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [projectNames, setProjectNames] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [clientLabel, setClientLabel] = useState("");
  const [projectId, setProjectId] = useState<number | null>(null);
  const [connectionScope, setConnectionScope] = useState<ConnectionScope>("workspace");
  const [scheduleManagement, setScheduleManagement] = useState(false);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>("collaborate");
  const [contactAccess, setContactAccess] = useState<ContactAccess>("none");
  const epoch = useRef(0);
  const loadedWorkspace = useRef<string | null>(null);

  useEffect(() => {
    const generation = ++epoch.current;
    if (!open || workspaceQuery.isPending) return;
    setStatus(null);
    setProjects([]);
    setProjectNames({});
    setBusy(false);
    setLoading(true);
    setError(null);
    void Promise.allSettled([
      externalConnectionsApi.status(),
      workspacePath ? projectMindApi.projectsList({ includeArchived: true }) : Promise.resolve([]),
    ]).then(([statusResult, projectsResult]) => {
      if (epoch.current !== generation) return;
      if (statusResult.status === "rejected") {
        setError(String(statusResult.reason));
        return;
      }
      const nextStatus = statusResult.value;
      const nextProjects = projectsResult.status === "fulfilled" ? projectsResult.value : [];
      if (projectsResult.status === "rejected") setError(String(projectsResult.reason));
      const nextWorkspace = nextStatus.binding
        ? `${nextStatus.binding.workspaceId}:${nextStatus.binding.generation}`
        : "closed";
      const changedWorkspace = loadedWorkspace.current !== nextWorkspace;
      if (changedWorkspace) {
        setCreating(false); setClientLabel(""); setCreated(false); setRevoking(null);
        setConnectionScope("workspace");
        setConnectionMode("collaborate");
        setScheduleManagement(false);
        setContactAccess("none");
        setProjectId(nextProjects.find((project) => !project.isArchived)?.id ?? null);
        loadedWorkspace.current = nextWorkspace;
      }
      setStatus(nextStatus);
      const active = nextProjects.filter((project) => !project.isArchived);
      setProjectNames(Object.fromEntries(nextProjects.map((project) => [project.id, project.name])));
      setProjects(active);
      if (!changedWorkspace) {
        setProjectId((current) => active.some((project) => project.id === current) ? current : active[0]?.id ?? null);
        if (active.length === 0) setConnectionScope("workspace");
      }
    }).finally(() => {
      if (epoch.current === generation) setLoading(false);
    });
    return () => { epoch.current++; };
  }, [open, workspacePath, workspaceQuery.isPending, workspaceQuery.dataUpdatedAt]);

  async function run(action: () => Promise<ExternalConnectionsStatus | unknown>, refreshOnError = false) {
    const generation = epoch.current;
    setBusy(true);
    setError(null);
    let failure: unknown = null;
    try {
      await action();
    } catch (reason) {
      failure = reason;
    }
    const applied = !failure;
    if (applied || refreshOnError) {
      try {
        const next = await externalConnectionsApi.status();
        if (epoch.current === generation) setStatus(next);
      } catch (reason) {
        failure = failure ? `${String(failure)}。刷新连接状态失败，${String(reason)}` : `更改已生效，但刷新连接状态失败，${String(reason)}`;
      }
    }
    if (epoch.current === generation) {
      if (failure) setError(String(failure));
      setBusy(false);
    }
    return epoch.current === generation && applied;
  }

  useSettingsDraft((!!clientLabel || connectionScope !== "workspace" || connectionMode !== "collaborate" || contactAccess !== "none" || scheduleManagement), busy);
  function resetConnectionDraft() {
    setCreating(false);
    setClientLabel("");
    setConnectionScope("workspace");
    setConnectionMode("collaborate");
    setContactAccess("none");
    setScheduleManagement(false);
    setProjectId(projects[0]?.id ?? null);
  }
  async function createConnection() {
    if (!binding) return;
    if (await run(() => externalConnectionsApi.create(binding, { clientLabel: clientLabel.trim(), projectIds: selectedProjectIds, workspaceContent: connectionScope === "workspace", allProjects: connectionScope === "workspace", writeOperations: selectedWriteOperations }))) {
      resetConnectionDraft();
      setCreated(true);
    }
  }
  const binding = status?.binding ?? null;
  const grants = status?.connections ?? [];
  const selectedProjectIds = connectionScope === "project" && projectId !== null ? [projectId] : [];
  const selectedWriteOperations = [...(connectionMode === "collaborate" ? COLLABORATE_OPERATIONS : []), ...(connectionScope === "workspace" && connectionMode === "collaborate" && scheduleManagement ? ["schedule.manage"] : []), ...(contactAccess !== "none" ? ["contact.read"] : []), ...(contactAccess === "write" && connectionMode === "collaborate" ? ["contact.write"] : [])];

  return (
    <div className="settings-stack" data-testid="external-connections-panel">
      <SectionHeader title="外部应用授权" description="允许终端助手等外部应用访问工作区，为每个应用分别设置权限。" />
      {loading && <p role="status" className="text-ui text-text-muted">正在读取连接状态…</p>}
      {error && <p role="alert" className="text-ui text-danger">{error}</p>}
      {created && <p role="status">应用已授权，连接权限立即生效。</p>}
      {status && <>
        <div className="settings-row">
          <div className="flex items-center gap-2"><h3>本机连接服务</h3>
          <StatusBadge tone={status.running ? "success" : "neutral"}>{status.running ? "服务运行中" : "服务未运行"}</StatusBadge></div>
          <Button variant={status.enabled ? "danger" : "secondary"} size="sm" disabled={busy} onClick={() => void run(() => externalConnectionsApi.enable(!status.enabled))}>
            {status.enabled ? "停用本机连接" : "启用本机连接"}
          </Button>
        </div>
        <p className="text-ui text-text-muted">本机连接服务的启用和停用立即生效。停用后，外部应用将无法连接。</p>
        {!binding && <p className="text-ui text-text-muted">打开工作区后才能创建连接。</p>}
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 border-t border-border pt-4">
          <div className="settings-row"><h3 className="text-body font-medium text-text">已授权的应用</h3>{binding && <Button size="sm" variant="secondary" aria-expanded={creating} onClick={() => { setCreating(value => !value); setCreated(false); }}>{creating ? "收起授权表单" : "授权新应用"}</Button>}</div>
        {binding && creating && <fieldset disabled={busy} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 border-t border-border pt-4">
          <h3 className="text-body font-medium text-text">授权新应用</h3>
          <p className="text-ui text-text-muted">以下内容尚未保存，点击「创建连接」后授权立即生效。</p>
          <label className="grid gap-1 text-ui text-text-muted">连接名称<TextField value={clientLabel} onChange={(event) => setClientLabel(event.target.value)} placeholder="例如：终端助手" /></label>
          <fieldset className="grid gap-1.5 text-ui text-text-muted">
            <legend className="mb-1">授权范围</legend>
            <label className="flex items-center gap-2"><input type="radio" name="connection-scope" checked={connectionScope === "workspace"} onChange={() => setConnectionScope("workspace")} />工作区（包含所有未归档项目）</label>
            <label className="flex items-center gap-2"><input type="radio" name="connection-scope" checked={connectionScope === "project"} disabled={projects.length === 0} onChange={() => setConnectionScope("project")} />单个项目</label>
          </fieldset>
          {connectionScope === "project" && <label className="grid gap-1 text-ui text-text-muted">授权的项目
            <SettingsSelect label="授权的项目" value={String(projectId ?? "")} options={projects.map(project => ({ value: String(project.id), label: project.name }))} onChange={value => setProjectId(value ? Number(value) : null)} />
          </label>}
          <fieldset className="grid gap-1.5 text-ui text-text-muted">
            <legend className="mb-1">权限</legend>
            <label className="flex items-center gap-2"><input type="radio" name="connection-mode" checked={connectionMode === "collaborate"} onChange={() => setConnectionMode("collaborate")} />协作（推荐）</label>
            <label className="flex items-center gap-2"><input type="radio" name="connection-mode" checked={connectionMode === "read_only"} onChange={() => { setConnectionMode("read_only"); setContactAccess(current => current === "write" ? "read" : current); }} />只读</label>
          </fieldset>
          <label className="grid gap-1 text-ui text-text-muted">通讯录
            <SettingsSelect label="通讯录" value={contactAccess} describedBy="connection-contacts-scope" options={[{ value: "none", label: "不授权" }, { value: "read", label: "读取" }, { value: "write", label: "读写", disabled: connectionMode === "read_only" }]} onChange={value => setContactAccess(value === "write" && connectionMode === "collaborate" ? "write" : value === "read" ? "read" : "none")} />
          </label>
          <p id="connection-contacts-scope" className="text-ui text-text-muted">授权将覆盖整个工作区共享通讯录，独立于项目权限，默认关闭。</p>
          <label className="flex items-center gap-2 text-ui text-text-muted"><input type="checkbox" checked={connectionScope === "workspace" && connectionMode === "collaborate" && scheduleManagement} disabled={connectionScope !== "workspace" || connectionMode !== "collaborate"} onChange={event => setScheduleManagement(event.target.checked)} />管理定时任务（可让 AI 操作整个工作区）</label>
          <p className="text-ui text-text-muted">
            {connectionScope === "workspace" ? "包含工作区直属内容和所有未归档项目，新建项目也会纳入。" : "仅所选项目的内容。"}
            {connectionMode === "collaborate" ? "可读写范围内的记录、文件与待办，恢复记录和文件历史版本，并撤销此连接自己的更改。" : "可读取范围内的记录、文件与待办。"}
            同时开放范围内的历史记录，仍会排除禁止 AI 读取的内容。
          </p>
          <div className="flex justify-end gap-2"><Button size="sm" disabled={busy} onClick={resetConnectionDraft}>取消</Button><Button size="sm" variant="primary" disabled={busy || (connectionScope === "project" && projectId === null) || !clientLabel.trim()} onClick={() => void createConnection()}>创建连接</Button></div>
        </fieldset>}
          {grants.length === 0 && <p className="text-ui text-text-muted">尚未授权外部应用。需要从终端或其他 AI 工具访问工作区时，可选择「授权新应用」。</p>}
          {grants.map((grant) => {
            const legacyObjects = grant.objects !== null;
            const canCopy = grant.enabled && !grant.revokedAt && !legacyObjects && !!status.cliPath && !!status.workspacePath;
            const command = canCopy && status.cliPath && status.workspacePath
              ? `${status.cliShell === "powershell" ? "& " : ""}${shellQuote(status.cliPath, status.cliShell)} doctor --workspace ${shellQuote(status.workspacePath, status.cliShell)} --connection ${shellQuote(grant.id, status.cliShell)} --json`
              : null;
            const mcpConfig = canCopy ? JSON.stringify({
              mcpServers: { projectmind: {
                command: status.cliPath,
                args: ["mcp", "serve", "--workspace", status.workspacePath, "--connection", grant.id],
              } },
            }, null, 2) : null;
            return <div key={grant.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 border-b border-border pb-3 text-ui">
              <div className="flex items-center gap-2"><strong className="text-text">{grant.clientLabel}</strong><StatusBadge tone={grant.enabled && !grant.revokedAt && !legacyObjects ? "success" : "neutral"}>{grant.revokedAt ? "已撤销" : legacyObjects ? "需重新授权" : grant.enabled ? "有效" : "已停用"}</StatusBadge></div>
              <p className="break-words text-text-muted">{grant.objects ? `指定 ${grant.objects.length} 个记录/文件` : grant.allProjects ? grant.workspaceContent ? "整个工作区（含新增项目）" : "所有未归档项目（含新增项目）" : `${grant.workspaceContent ? "工作区内容；" : ""}项目：${grant.projectIds.map((id) => projectNames[id] ?? "已移除的项目").join("、") || "无"}`}；{grantPermissions(grant.operations)}{grant.operations.includes("session.read") ? "，包含会话依据" : ""}</p>
              {legacyObjects && <p className="text-danger">旧对象范围连接已停用。请重新选择工作区或项目范围并创建连接。</p>}
              {grant.objects && <details className="min-w-0 text-text-muted"><summary className="cursor-pointer">查看指定对象</summary><ul className="grid min-w-0 gap-1 pl-4">{grant.objects.map((object) => <li key={`${object.scope.kind}:${object.scope.kind === "project" ? object.scope.projectId : "workspace"}:${object.kind}:${object.id}`} className="break-all">{object.kind === "file" ? "文件" : "记录"} · {object.id} · {object.scope.kind === "project" ? projectNames[object.scope.projectId] ?? `项目 ${object.scope.projectId}` : "工作区内容"}</li>)}</ul></details>}
              <div className="flex flex-wrap gap-2">
                {command && <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(command).catch((reason: unknown) => setError(String(reason)))}>复制 CLI 命令</Button>}
                {mcpConfig && <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(mcpConfig).catch((reason: unknown) => setError(String(reason)))}>复制 MCP 配置</Button>}
                {!grant.revokedAt && binding && <Button size="sm" variant="danger" disabled={busy} onClick={() => setRevoking(grant.id)}>撤销</Button>}
              </div>
              {revoking === grant.id && <div role="alert" className="settings-block"><p>撤销后「{grant.clientLabel}」将立即失去访问权限。重新使用需要再次授权。</p><div className="flex gap-2"><Button size="sm" onClick={() => setRevoking(null)}>取消</Button><Button size="sm" variant="danger" disabled={busy} onClick={() => void run(() => externalConnectionsApi.revoke(binding!, grant.id), true).then(ok => { if (ok) setRevoking(null); })}>确认撤销</Button></div></div>}
              {mcpConfig && <p className="text-text-muted">MCP 权限与此连接的授权一致。</p>}
            </div>;
          })}
        </div>
        <details className="settings-disclosure"><summary>高级设置 · 终端命令</summary><div><p className="text-ui text-text-muted">安装命令后，可从终端或支持 MCP 的 AI 工具连接本应用。</p>
        <CliInstallation
          installation={status.cliInstallation}
          busy={busy}
          onInstall={() => void run(() => externalConnectionsApi.installCli(), true)}
          onUninstall={() => void run(() => externalConnectionsApi.uninstallCli(), true)}
        />
        </div></details>
      </>}
    </div>
  );
}
