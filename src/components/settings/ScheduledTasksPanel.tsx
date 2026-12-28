import { Textarea } from "../../ui/shadcn/textarea";
import { SettingsSelect } from "./SettingsSelect";
import { SettingsDraftBoundary } from "./useSettingsDraft";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Plus } from "lucide-react";
import { dshAssistantApi } from "../../services/dshAssistantApi";
import { dshScheduleApi, type DshScheduledTask, type DshScheduledTaskInput, type DshScheduleRule } from "../../services/dshScheduleApi";
import { openProjectContent } from "../../services/projectContentApi";
import { useAgentPanelStore } from "../../state/agent-panel-store";
import { getErrorMessage } from "../../lib/errors";
import { queryKeys } from "../../lib/queryKeys";
import { Button, Dialog, TextField, SectionHeader, StatusBadge } from "../../ui/components";
import { useFocusedProjectContent } from "../home/useFocusedProjectContent";
import { HomeSidebarList } from "../home/HomeSidebarList";
import "./scheduled-tasks.css";

type Session = { id: string; title: string };
const dayNames = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
function localDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function fresh(sessionId: string): DshScheduledTaskInput {
  return { title: "", prompt: "", sessionId, enabled: true, rule: { kind: "days", startDate: localDate(), time: "09:00", interval: 1 } };
}
function dateLabel(value: string | null) { return value ? new Date(value).toLocaleString() : "—"; }
function ruleLabel(rule: DshScheduleRule) {
  if (rule.kind === "hours") return `每 ${rule.interval} 小时`;
  if (rule.kind === "days") return `每 ${rule.interval} 天 ${rule.time}`;
  if (rule.kind === "weekdays") return `周一至周五 ${rule.time}`;
  if (rule.kind === "weeks") return `每 ${rule.interval} 周 · ${rule.weekdays?.map(day => dayNames[day - 1]).join("、")} ${rule.time}`;
  return `每月 ${rule.dayOfMonth} 日 ${rule.time}`;
}

export function ScheduledTasksPanel({ open, onRunStarted }: { open: boolean; onRunStarted?: () => void }) {
  const workspaceRoot = useAgentPanelStore(state => state.workspaceRoot);
  if (!workspaceRoot) return <SectionHeader title="定时任务" description="打开工作区后，可以安排助手按计划执行任务。" />;
  return <WorkspaceScheduledTasks key={JSON.stringify([workspaceRoot, open])} workspaceRoot={workspaceRoot} open={open} onRunStarted={onRunStarted} />;
}

function WorkspaceScheduledTasks({ workspaceRoot, open, onRunStarted }: { workspaceRoot: string; open: boolean; onRunStarted?: () => void }) {
  const queryClient = useQueryClient();
  const tasksKey = queryKeys.scheduledTasks(workspaceRoot);
  const sessionsKey = queryKeys.scheduledTaskSessions(workspaceRoot);
  // Native schedule reads ensure runtime readiness. Display the result before
  // enumerating Sessions, which may load a much larger conversation catalog.
  const tasksQuery = useQuery({ queryKey: tasksKey, queryFn: async ({ signal }) => { const tasks = await dshScheduleApi.list(); signal.throwIfAborted(); return tasks; }, enabled: open, retry: false, refetchOnWindowFocus: false });
  const sessionsQuery = useQuery({ queryKey: sessionsKey, queryFn: async ({ signal }) => { const sessions = await dshAssistantApi.sessions(null); signal.throwIfAborted(); return sessions; }, enabled: open && tasksQuery.isSuccess, retry: false, refetchOnWindowFocus: false });
  const tasks = tasksQuery.data ?? [];
  const sessions = sessionsQuery.data ?? [];
  const loading = tasksQuery.isPending;
  function setTasks(update: (values: DshScheduledTask[]) => DshScheduledTask[]) {
    queryClient.setQueryData<DshScheduledTask[]>(tasksKey, values => update(values ?? []));
  }
  function setSessions(update: (values: Session[]) => Session[]) { queryClient.setQueryData<Session[]>(sessionsKey, values => update(values ?? [])); }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<DshScheduledTaskInput | null>(null);
  const initialDraft = useRef<DshScheduledTaskInput | null>(null);
  const changed = !!draft && JSON.stringify(draft) !== JSON.stringify(initialDraft.current);
  const [editing, setEditing] = useState<DshScheduledTask | null>(null);
  const [deleting, setDeleting] = useState<DshScheduledTask | null>(null);
  const [runningTask, setRunningTask] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const runRequests = useRef(new Map<string, string>());
  const alive = useRef(false);
  const mutation = useRef(false);
  const saveRequest = useRef<{ payload: string; id: string } | null>(null);
  const { activeSessionId } = useFocusedProjectContent(workspaceRoot, null);
  useLayoutEffect(() => { alive.current = open; return () => { alive.current = false; }; }, [open]);
  function load() {
    setError(null);
    void tasksQuery.refetch();
    if (tasksQuery.isSuccess) void sessionsQuery.refetch();
  }
  useEffect(() => {
    if (!open) return;
    const refresh = () => { if (!mutation.current) void load(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("mind:dsh-scheduled-tasks-changed", refresh);
    return () => { window.removeEventListener("focus", refresh); window.removeEventListener("mind:dsh-scheduled-tasks-changed", refresh); };
  }, [open, workspaceRoot, tasksQuery.isSuccess, tasksQuery.refetch, sessionsQuery.refetch]);
  async function mutate(action: () => Promise<void>) {
    if (mutation.current) return;
    mutation.current = true;
    setBusy(true); setError(null);
    try { await queryClient.cancelQueries({ queryKey: tasksKey }); if (alive.current) await action(); }
    catch (reason) { if (alive.current) setError(getErrorMessage(reason, "定时任务操作失败")); }
    finally { mutation.current = false; if (alive.current) setBusy(false); }
  }
  async function run(task: DshScheduledTask) {
    const requestId = runRequests.current.get(task.id) ?? crypto.randomUUID();
    runRequests.current.set(task.id, requestId);
    await mutate(async () => {
      setRunningTask(task.id); setNotice(null);
      try {
        const saved = await dshScheduleApi.run(task.id, requestId);
        if (!alive.current) return;
        setTasks(values => values.map(value => value.id === saved.id ? saved : value));
        await openProjectContent({ workspaceRoot, projectId: null, object: { kind: "session", id: saved.sessionId, title: sessions.find(session => session.id === saved.sessionId)?.title || saved.title } });
        if (!alive.current) return;
        runRequests.current.delete(task.id);
        setNotice(`“${saved.title}”已发送到原会话，可在会话中查看 AI 执行结果。`);
        onRunStarted?.();
      } finally { if (alive.current) setRunningTask(null); }
    });
  }
  function begin(task?: DshScheduledTask) {
    saveRequest.current = null;
    setError(null);
    setEditing(task ?? null);
    initialDraft.current = task ? { title: task.title, prompt: task.prompt, sessionId: task.sessionId, enabled: task.enabled, rule: { ...task.rule, weekdays: task.rule.weekdays?.slice() } } : fresh(activeSessionId && sessions.some(session => session.id === activeSessionId) ? activeSessionId : sessions[0]?.id ?? "");
    setDraft(initialDraft.current);
  }
  useEffect(() => {
    if (!sessions.length) return;
    const sessionId = activeSessionId && sessions.some(session => session.id === activeSessionId) ? activeSessionId : sessions[0].id;
    if (initialDraft.current && !initialDraft.current.sessionId) initialDraft.current = { ...initialDraft.current, sessionId };
    setDraft(value => value && !value.sessionId ? { ...value, sessionId } : value);
  }, [sessionsQuery.data, activeSessionId]);
  function ruleKind(kind: DshScheduleRule["kind"]) {
    if (!draft) return;
    const { startDate, time } = draft.rule;
    setDraft({ ...draft, rule: { kind, startDate, time, ...(kind === "hours" || kind === "days" || kind === "weeks" ? { interval: 1 } : {}), ...(kind === "weeks" ? { weekdays: [1] } : {}), ...(kind === "monthly" ? { dayOfMonth: 1 } : {}) } });
  }
  async function save() {
    if (!draft) return;
    const input = { ...draft, title: draft.title.trim(), prompt: draft.prompt.trim() };
    const payload = JSON.stringify([editing?.id, input]);
    if (saveRequest.current?.payload !== payload) saveRequest.current = { payload, id: crypto.randomUUID() };
    const requestId = saveRequest.current.id;
    await mutate(async () => {
      const saved = editing ? await dshScheduleApi.update(editing.id, input, requestId) : await dshScheduleApi.create(input, requestId);
      if (alive.current) { setTasks(values => editing ? values.map(task => task.id === saved.id ? saved : task) : [...values, saved]); setDraft(null); setEditing(null); setNotice("定时任务已保存"); }
    });
  }
  return <section className="settings-stack" aria-label="定时任务设置">
    <SectionHeader title="定时任务" description="让助手在指定的工作区对话中按计划执行任务。助手可以查看整个工作区和所有项目。"
      actions={<div className="scheduled-tasks__actions">
        <Button size="sm" disabled={tasksQuery.isFetching || busy} onClick={load}>刷新</Button>
        <Button size="sm" variant="secondary" leadingIcon={<Plus size={14} />} disabled={busy} onClick={() => begin()}>新建定时任务</Button>
      </div>} />
    <div className="settings-row">
      <h3>任务列表</h3>
      <span className="text-ui text-text-muted">本机时区 · {Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
    </div>
    {error ? <div role="alert"><p>{error}</p><Button size="sm" disabled={busy} onClick={() => void load()}>重新读取</Button></div> : null}
    {tasksQuery.error ? <div role="alert"><p>{getErrorMessage(tasksQuery.error, "读取定时任务失败")}</p><Button size="sm" disabled={tasksQuery.isFetching || busy} onClick={load}>重新读取任务</Button></div> : null}
    {sessionsQuery.error ? <div role="alert"><p>{getErrorMessage(sessionsQuery.error, "读取工作区会话失败")}</p><Button size="sm" disabled={sessionsQuery.isFetching || busy} onClick={() => void sessionsQuery.refetch()}>重新读取会话</Button></div> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {tasksQuery.isFetching ? <p role="status">{loading ? "正在读取定时任务…" : "正在刷新定时任务…"}</p> : null}
    {sessionsQuery.isFetching ? <p role="status">正在读取工作区会话…</p> : null}
    <div className="scheduled-tasks__list"><HomeSidebarList label="定时任务列表">
      {!loading && !tasks.length ? <p className="home-side__empty">暂无定时任务</p> : null}
      {tasks.map(task => <article key={task.id} className="scheduled-tasks__item">
        <div className="scheduled-tasks__heading"><h3><Clock size={14} />{task.title}</h3><StatusBadge tone={task.enabled ? "success" : "neutral"}>{task.enabled ? "已启用" : "已暂停"}</StatusBadge></div>
        <p className="text-ui text-text-muted">{ruleLabel(task.rule)} · {task.timeZone}</p><p className="text-ui text-text-soft">会话：{sessions.find(session => session.id === task.sessionId)?.title || task.sessionId}</p>
        <p className="text-ui text-text-soft">下次：{dateLabel(task.nextRunAt)}<br />上次：{dateLabel(task.lastRunAt)}</p>
        {task.lastError ? <p className="text-ui text-danger">{task.lastError}</p> : null}
        <div className="scheduled-tasks__actions"><Button size="sm" disabled={busy || loading} onClick={() => void run(task)}>{runningTask === task.id ? "正在触发…" : runRequests.current.has(task.id) ? "重试执行" : "立即执行"}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => begin(task)}>编辑</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void mutate(async () => { const saved = await dshScheduleApi.update(task.id, { title: task.title, prompt: task.prompt, sessionId: task.sessionId, rule: task.rule, enabled: !task.enabled }); if (alive.current) { setTasks(values => values.map(value => value.id === saved.id ? saved : value)); setNotice(saved.enabled ? "任务已启用" : "任务已暂停"); } })}>{task.enabled ? "暂停" : "启用"}</Button>
          <Button size="sm" variant="danger" disabled={busy} onClick={() => setDeleting(task)}>删除</Button></div>
      </article>)}
    </HomeSidebarList></div>
    <p className="text-ui text-text-muted">应用运行且工作区已解锁时执行。错过多次时，恢复后只补跑最近一次。</p>
    <SettingsDraftBoundary dirty={changed}>{requestLeave => <Dialog bodyClassName="settings-form-body" open={draft !== null} title={editing ? "编辑定时任务" : "新建定时任务"} onClose={() => { if (!busy) requestLeave(() => setDraft(null)); }} footer={<><Button disabled={busy} onClick={() => setDraft(null)}>取消</Button><Button variant="primary" disabled={busy || !changed || !draft?.title.trim() || !draft.prompt.trim() || !draft.sessionId || !draft.rule.startDate || !draft.rule.time || (draft.rule.kind === "weeks" && !draft.rule.weekdays?.length) || ((draft.rule.kind === "hours" || draft.rule.kind === "days" || draft.rule.kind === "weeks") && (!Number.isSafeInteger(draft.rule.interval) || (draft.rule.interval ?? 0) < 1)) || (draft.rule.kind === "monthly" && (!Number.isSafeInteger(draft.rule.dayOfMonth) || (draft.rule.dayOfMonth ?? 0) < 1 || (draft.rule.dayOfMonth ?? 0) > 31))} onClick={() => void save()}>保存任务</Button></>}>
      {draft ? <div className="scheduled-tasks__form">
        {changed && <p className="text-ui text-text-muted" role="status">有未保存的更改</p>}
        <label>任务名称<TextField aria-label="任务名称" value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>任务内容<Textarea data-appearance="layout" className="scheduled-tasks__textarea" aria-label="任务内容" rows={4} value={draft.prompt} onChange={event => setDraft({ ...draft, prompt: event.target.value })} /></label>
        <label>绑定会话<SettingsSelect label="绑定会话" disabled={!!editing || busy} value={draft.sessionId} onChange={value => setDraft({ ...draft, sessionId: value })} options={[{ value: "", label: "选择工作区会话", disabled: true }, ...(editing && !sessions.some(session => session.id === editing.sessionId) ? [{ value: editing.sessionId, label: editing.sessionId }] : []), ...sessions.map(session => ({ value: session.id, label: session.title || "新会话" }))]} /></label>
        {editing ? <p className="text-ui text-text-soft">绑定会话在创建后保持不变。</p> : <Button size="sm" variant="ghost" disabled={busy} onClick={() => void mutate(async () => { const id = await dshAssistantApi.selectSession(null, null); if (!alive.current) return; await queryClient.cancelQueries({ queryKey: sessionsKey }); if (alive.current) { setSessions(values => values.some(session => session.id === id) ? values : [...values, { id, title: "新会话" }]); setDraft(value => value ? { ...value, sessionId: id } : value); void sessionsQuery.refetch(); } })}>新建工作区会话</Button>}
        <div className="scheduled-tasks__columns"><label>首次日期<TextField type="date" aria-label="首次日期" value={draft.rule.startDate} onChange={event => setDraft({ ...draft, rule: { ...draft.rule, startDate: event.target.value } })} /></label><label>执行时间<TextField type="time" aria-label="执行时间" value={draft.rule.time} onChange={event => setDraft({ ...draft, rule: { ...draft.rule, time: event.target.value } })} /></label></div>
        <label>重复方式<SettingsSelect label="重复方式" value={draft.rule.kind} onChange={value => ruleKind(value as DshScheduleRule["kind"])} options={[{value:"hours",label:"每 N 小时"},{value:"days",label:"每 N 天"},{value:"weekdays",label:"周一至周五"},{value:"weeks",label:"每 N 周"},{value:"monthly",label:"每月指定日期"}]} /></label>
        {draft.rule.kind === "hours" || draft.rule.kind === "days" || draft.rule.kind === "weeks" ? <label>重复间隔<TextField type="number" min={1} step={1} aria-label="重复间隔" value={draft.rule.interval ?? 1} onChange={event => setDraft({ ...draft, rule: { ...draft.rule, interval: Number(event.target.value) } })} /></label> : null}
        {draft.rule.kind === "weeks" ? <fieldset><legend>每周执行日</legend><div className="scheduled-tasks__days">{dayNames.map((name, index) => <label key={name}><input type="checkbox" checked={draft.rule.weekdays?.includes(index + 1) ?? false} onChange={event => { const days = draft.rule.weekdays ?? []; setDraft({ ...draft, rule: { ...draft.rule, weekdays: (event.target.checked ? [...days, index + 1] : days.filter(day => day !== index + 1)).sort((a, b) => a - b) } }); }} />{name}</label>)}</div></fieldset> : null}
        {draft.rule.kind === "monthly" ? <label>每月日期<TextField type="number" min={1} max={31} step={1} aria-label="每月日期" value={draft.rule.dayOfMonth ?? 1} onChange={event => setDraft({ ...draft, rule: { ...draft.rule, dayOfMonth: Number(event.target.value) } })} /><span className="text-ui text-text-soft">当月没有该日期时跳过。</span></label> : null}
        <p className="text-ui text-text-soft">时区：{editing?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}（本机时区）</p>
        <label className="scheduled-tasks__enabled"><input type="checkbox" checked={draft.enabled} onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />启用任务</label>
        {error ? <p role="alert" className="text-ui text-danger">{error}</p> : null}
      </div> : null}
    </Dialog>}</SettingsDraftBoundary>
    <Dialog bodyClassName="settings-form-body" open={!!deleting} title="删除定时任务" onClose={() => { if (!busy) setDeleting(null); }} footer={<><Button disabled={busy} onClick={() => setDeleting(null)}>取消</Button><Button variant="danger" disabled={busy} onClick={() => { if (deleting) void mutate(async () => { await dshScheduleApi.delete(deleting.id); if (alive.current) { setTasks(values => values.filter(task => task.id !== deleting.id)); setDeleting(null); } }); }}>确认删除</Button></>}><p>删除“{deleting?.title}”？原会话与历史内容会保留。</p>{error ? <p role="alert" className="text-ui text-danger">{error}</p> : null}</Dialog>
  </section>;
}
