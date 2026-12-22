import { FileIcon } from "../document/FileIcon";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DshSettingsHost } from "@project-mind/dsh-ui/adapters";
import { DSH_BUSY_MESSAGE } from "../../lib/dsh-host-events";
import { useLocation, useParams } from "react-router-dom";
import { getErrorMessage } from "../../lib/errors";
import { parseRouteId } from "../../lib/formatters";
import { queryKeys } from "../../lib/queryKeys";
import type { AiSettingsSnapshot } from "../../lib/types";
import { dshAssistantApi } from "../../services/dshAssistantApi";
import { useAgentPanelStore } from "../../state/agent-panel-store";
import { useUiStore } from "../../state/ui-store";
import { Button, SectionHeader } from "../../ui/components";
import "../agent/dsh-assistant.css";

export function DshSettingsPanel({ open }: { open: boolean }) {
  const params = useParams();
  const location = useLocation();
  const binding = useAgentPanelStore(state => state.binding);
  const routeProject = parseRouteId(params.projectId);
  const workspacePage = location.pathname === "/projects" || location.pathname.startsWith("/workspace");
  const projectId = routeProject ?? (!workspacePage && binding?.scope.kind === "project" ? binding.scope.projectId : null);
  const client = useQueryClient();
  const openSettings = useUiStore(state => state.openSettings);
  const subscribe = useCallback((notify: () => void) => client.getQueryCache().subscribe(event => {
    if (event.query.queryKey[0] === queryKeys.aiSettings[0]) notify();
  }), [client]);
  const snapshot = useCallback(() => {
    const settings = client.getQueryData<AiSettingsSnapshot>(queryKeys.aiSettings);
    return JSON.stringify(settings);
  }, [client]);
  const fingerprint = useSyncExternalStore(subscribe, snapshot);
  const [mode, setMode] = useState<"plugins" | "settings" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useAgentPanelStore(state => state.runningBinding);
  const key = JSON.stringify(["settings", binding?.workspaceRoot, projectId, fingerprint, attempt]);
  const requested = open && mode !== null;
  const ready = requested && loadedKey === key && !running;
  const identity = JSON.stringify([open, key]);
  const current = useRef(identity);
  current.current = identity;
  const alive = useRef(true);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const hostError = useCallback((message: string) => { if (open && alive.current && current.current === identity) setError(message); }, [open, identity]);

  useEffect(() => {
    if (!requested || running) return;
    let cancelled = false;
    setLoadedKey(null); setError(null);
    void dshAssistantApi.start(key, projectId).then(() => { if (!cancelled) setLoadedKey(key); }, reason => {
      if (!cancelled) setError(getErrorMessage(reason, "对话助手启动失败"));
    });
    return () => { cancelled = true; };
  }, [requested, projectId, key, running]);

  return <section className="settings-stack">
    <SectionHeader title="助手插件" description="插件为对话助手增加工具。只有需要安装扩展、调整工具限制或排查问题时，才需要来这里。" />
    <div className="settings-block">
      <div className="settings-row">
        <div>
          <h3>安装与管理插件</h3>
          <p className="mt-1 text-ui text-text-muted">添加、启停和配置扩展工具。插件可以访问本机资源，请只安装可信来源的插件。</p>
        </div>
        <Button size="sm" aria-expanded={mode === "plugins"} aria-controls="assistant-plugins"
          onClick={() => setMode(mode === "plugins" ? null : "plugins")}>{mode === "plugins" ? "收起管理" : "管理插件"}</Button>
      </div>
      <div className="settings-row border-t border-border pt-3">
        <div>
          <h3>内置插件状态</h3>
          <p className="mt-1 text-ui text-text-muted">查看内置工具是否已加载，排查工具无法使用的问题。</p>
        </div>
        <Button size="sm" aria-expanded={mode === "settings"} aria-controls="assistant-plugins"
          onClick={() => setMode(mode === "settings" ? null : "settings")}>{mode === "settings" ? "收起列表" : "查看状态"}</Button>
      </div>
    </div>
    <div id="assistant-plugins" hidden={!mode}>
      {mode && (running ? <p role="status">{DSH_BUSY_MESSAGE}</p> : error ? <div role="alert" className="settings-block">
        <p className="text-danger">{error}</p>
        <div className="flex gap-2"><Button size="sm" onClick={() => setAttempt(value => value + 1)}>重试</Button>
        <Button size="sm" variant="ghost" onClick={() => openSettings("ai-models")}>模型设置</Button></div>
      </div> : !ready ? <p role="status">正在读取插件…</p> :
        <div className="dsh-settings__host"><DshSettingsHost FileIcon={FileIcon} key={key} projectId={projectId} mode={mode} onError={hostError} /></div>)}
    </div>
  </section>;
}
