import { SettingsSelect } from "./SettingsSelect";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { assistantModel } from "../../lib/agent-model";
import { agentQueryKeys } from "../../lib/agent-query-keys";
import type { AgentScopeSettings } from "../../lib/agent-types";
import { publishAgentSettings, WORKSPACE_AGENT_SCOPE } from "../../lib/agent-workspace-settings";
import { queryKeys } from "../../lib/queryKeys";
import { agentApi } from "../../services/agentApi";
import { projectMindApi } from "../../services/projectMindApi";
import { useUiStore } from "../../state/ui-store";
import { Button, SectionHeader } from "../../ui/components";
import { AgentScheduleSettings } from "../agent/AgentScheduleSettings";
import { agentFailureMessage } from "../../lib/agent-errors";

type SettingsPatch = Partial<Pick<AgentScopeSettings, "enabled" | "executionMode" | "overviewIntervalHours" | "overviewLocalTime" | "overviewTimezone">>;

export function AgentSettingsPanel({ open, onModels }: { open: boolean; onModels?: () => void }) {
  const client = useQueryClient();
  const openSettings = useUiStore(state => state.openSettings);
  const status = useQuery({ queryKey: agentQueryKeys.status, queryFn: () => agentApi.statusGet(), enabled: open, retry: false });
  const binding = status.data?.binding;
  const key = binding ? agentQueryKeys.settings(binding, WORKSPACE_AGENT_SCOPE) : ["agent", "settings", "closed"];
  const settingsQuery = useQuery({ queryKey: key, queryFn: () => agentApi.settingsGet(binding!, WORKSPACE_AGENT_SCOPE), enabled: open && !!binding, retry: false });
  const ai = useQuery({ queryKey: queryKeys.aiSettings, queryFn: projectMindApi.aiSettingsGet, enabled: open });
  const settings = settingsQuery.data ?? null;
  const model = assistantModel(ai.data, null, "default");
  const [savedField, setSavedField] = useState<"enabled" | "executionMode" | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const loaded = !status.isFetching && !!binding && !!settings;

  async function save(patch: SettingsPatch): Promise<boolean> {
    if (!loaded || !binding || !settings || savingRef.current) return false;
    setSavedField(null);
    savingRef.current = true; setSaving(true); setError(null);
    try {
      const firstEnable = patch.enabled === true && !settings.enabled && settings.revision === 0;
      const next = { ...settings, ...(firstEnable ? { overviewTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}), ...patch };
      const saved = await agentApi.settingsUpdate(binding, { settings: next, expectedRevision: settings.revision });
      client.setQueryData(key, saved);
      publishAgentSettings(binding, saved);
      setSavedField(patch.enabled !== undefined ? "enabled" : patch.executionMode ? "executionMode" : null);
      return true;
    } catch (failure) { setError(agentFailureMessage(failure)); return false; }
    finally { savingRef.current = false; setSaving(false); }
  }
  const loadError = status.error || settingsQuery.error || ai.error;
  return <div className="settings-stack">
    <SectionHeader title="资料自动整理" description="让助手定期整理工作区里有变化的资料。关闭后仍可正常使用聊天。" />
    {status.isPending || settingsQuery.isLoading ? <p role="status">正在读取设置…</p> : null}
    {!status.isPending && !binding && !status.error ? <p role="status">请先打开工作区。</p> : null}
    {loadError || error ? <div role="alert" className="settings-block text-danger">
      <p>{error || agentFailureMessage(loadError)}</p>
      <div><Button size="sm" onClick={() => { setError(null); void status.refetch(); if (binding) void settingsQuery.refetch(); void ai.refetch(); }}>刷新设置</Button></div>
    </div> : null}
    <section className="settings-block" aria-label="自动整理">
      <div className="settings-row">
        <div>
          <h3>自动整理资料</h3>
          <p className="mt-1 text-ui text-text-muted">应用运行时按计划整理，错过的任务会在下次运行时合并处理。</p>
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" aria-label="启用资料自动整理" checked={settings?.enabled ?? false} disabled={!loaded || saving}
            onChange={event => void save({ enabled: event.target.checked })} />
          {settings?.enabled ? "已开启" : "已关闭"}
          <span role="status" className="text-ui text-text-muted">{savedField === "enabled" ? "已自动保存" : "自动保存"}</span>
        </label>
      </div>
      <div className="settings-row">
        <div>
          <h3>通用默认模型</h3>
          <p className="mt-1 text-ui text-text-muted">{ai.isPending ? "正在读取模型配置…" : model.label}</p>
          {ai.data && model.reason && ai.data.profiles.length > 0 ? <p role="status" className="text-ui text-danger">{model.reason}</p> : null}
        </div>
        <Button size="sm" onClick={onModels ?? (() => openSettings("ai-models"))}>模型设置</Button>
      </div>
      {!status.isPending && binding && !status.data?.runtimeAvailable ? <p role="status" className="text-ui text-danger">内置助手运行资源不可用，请检查应用安装。</p> : null}
    </section>
    <AgentScheduleSettings settings={settings} disabled={!loaded} saving={saving} onSave={save} />
    <details className="settings-disclosure">
      <summary>高级设置 · 命令行执行权限</summary>
      <div className="settings-row">
        <div>
          <h3>执行模式</h3>
          <p className="mt-1 text-ui text-text-muted">仅影响新启动的命令行任务。聊天权限在对话中单独设置。</p>
          <span role="status" className="text-ui text-text-muted">{savedField === "executionMode" ? "已自动保存" : "自动保存"}</span>
        </div>
        <SettingsSelect label="执行模式" value={settings?.executionMode ?? "review"} disabled={!loaded || saving}
          options={[{value: "read_only", label: "仅讨论，不修改内容"}, {value: "review", label: "修改前需要确认"}, {value: "collaborate", label: "允许直接修改"}]}
          onChange={value => void save({ executionMode: value as AgentScopeSettings["executionMode"] })} />
      </div>
    </details>
  </div>;
}
