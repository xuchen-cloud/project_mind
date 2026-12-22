import { SettingsSelect } from "./SettingsSelect";
import { useSettingsDraft } from "./useSettingsDraft";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { getErrorMessage } from "../../lib/errors";
import { queryKeys } from "../../lib/queryKeys";
import type { AiNetworkSettings, AiProxyMode, AiSettingsSnapshot } from "../../lib/types";
import { projectMindApi } from "../../services/projectMindApi";
import { useFeedbackStore } from "../../state/feedback-store";
import { Button, TextField } from "../../ui/components";
import {
  settingsFieldClassName,
  settingsFieldHintClassName,
  settingsFieldLabelClassName,
} from "./shared";

export function AiNetworkSettingsPanel({ network }: { network: AiNetworkSettings }) {
  const queryClient = useQueryClient();
  const { pushToast, setStatus } = useFeedbackStore();
  const [mode, setMode] = useState<AiProxyMode>(network.mode);
  const [proxyUrl, setProxyUrl] = useState(network.proxyUrl ?? "");
  const [username, setUsername] = useState(network.username ?? "");
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [savePending, setSavePending] = useState(false);

  useEffect(() => {
    setMode(network.mode);
    setProxyUrl(network.proxyUrl ?? "");
    setUsername(network.username ?? "");
    setPassword("");
    setClearPassword(false);
  }, [network.mode, network.proxyUrl, network.username, network.hasStoredPassword]);

  const save = async () => {
    setSavedNotice(false);
    setSavePending(true);
    let saved: AiNetworkSettings;
    try {
      saved = await projectMindApi.aiNetworkSettingsUpsert({
        mode,
        proxyUrl: mode === "custom" ? proxyUrl.trim() : null,
        ...(mode === "custom" ? {
          username: username.trim() || null,
          ...(clearPassword ? { password: "" } : password ? { password } : {}),
        } : {}),
      });
    } catch (error) {
      const detail = getErrorMessage(error, "保存 AI 连接设置失败");
      setStatus({ tone: "error", label: "Error", message: "保存 AI 连接设置失败" });
      pushToast({ tone: "error", title: "保存 AI 连接设置失败", detail });
      setSavePending(false);
      return;
    }
    setPassword("");
    setClearPassword(false);
    setSavedNotice(true);
    queryClient.setQueryData<AiSettingsSnapshot>(queryKeys.aiSettings, (current) =>
      current ? { ...current, network: saved } : current,
    );
    setStatus({ tone: "success", label: "Saved", message: "AI 连接设置已保存" });
    setSavePending(false);
    void queryClient.invalidateQueries({ queryKey: queryKeys.aiSettings });
  };

  const dirty =
    mode !== network.mode ||
    (mode === "custom" && (
      proxyUrl.trim() !== (network.proxyUrl ?? "") ||
      username.trim() !== (network.username ?? "") ||
      password.length > 0 ||
      clearPassword
    ));

  useSettingsDraft(dirty, savePending);

  return (
    <section className="border-b border-border pb-4">
      <h3>网络代理</h3>
      <p className="mt-2 text-body text-text-muted">
        保存后用于新的 AI 请求，正在进行的对话和后台任务不受影响。
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2.5">
        <label className={`${settingsFieldClassName} min-w-44 flex-1`}>
          <span className={settingsFieldLabelClassName}>连接方式</span>
          <SettingsSelect label="连接方式" value={mode} disabled={savePending}
            options={[
              {value: "system", label: "系统代理（默认）"},
              {value: "custom", label: "自定义代理"},
              {value: "direct", label: "直连"},
            ]} onChange={value => setMode(value as AiProxyMode)} />
        </label>
        {mode === "custom" ? (
          <label className={`${settingsFieldClassName} min-w-56 flex-[2]`}>
            <span className={settingsFieldLabelClassName}>代理地址</span>
            <TextField
              fieldSize="sm"
              value={proxyUrl}
              disabled={savePending}
              onChange={(event) => setProxyUrl(event.target.value)}
              placeholder="http://127.0.0.1:7890"
            />
          </label>
        ) : null}
      </div>
      {mode === "custom" ? (
        <div className="mt-2.5 flex flex-wrap items-end gap-2.5">
          <label className={`${settingsFieldClassName} min-w-44 flex-1`}>
            <span className={settingsFieldLabelClassName}>代理用户名（可选）</span>
            <TextField
              fieldSize="sm"
              value={username}
              disabled={savePending}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
            />
          </label>
          <label className={`${settingsFieldClassName} min-w-44 flex-1`}>
            <span className={settingsFieldLabelClassName}>代理密码（可选）</span>
            <TextField
              fieldSize="sm"
              type="password"
              value={password}
              disabled={savePending || clearPassword}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={network.hasStoredPassword && !clearPassword && proxyUrl.trim() === (network.proxyUrl ?? "") && username.trim() === (network.username ?? "") ? "已保存，留空保持" : "留空表示不设置密码"}
              autoComplete="new-password"
            />
          </label>
          {network.hasStoredPassword ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={savePending}
              onClick={() => {
                setPassword("");
                setClearPassword((current) => !current);
              }}
            >
              {clearPassword ? "保留已保存密码" : "清除已保存密码"}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="mt-2.5 flex flex-wrap justify-end items-center gap-2">
        <span className="mr-auto text-ui text-text-muted" role="status">{dirty ? "有未保存的更改" : savedNotice ? "连接方式已保存" : ""}</span>
        {dirty && <Button size="sm" disabled={savePending} onClick={() => {
          setMode(network.mode);
          setProxyUrl(network.proxyUrl ?? "");
          setUsername(network.username ?? "");
          setPassword("");
          setClearPassword(false);
          setSavedNotice(false);
        }}>取消</Button>}
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={!dirty || savePending}
          onClick={() => void save()}
        >
          {savePending ? "保存中..." : "保存连接方式"}
        </Button>
      </div>
      <p className={`mt-2 ${settingsFieldHintClassName}`}>
        {mode === "system"
          ? "优先使用 HTTP_PROXY / HTTPS_PROXY；否则读取 macOS 的静态 HTTP/HTTPS 代理或 Windows 的统一静态代理。暂不支持 PAC/WPAD。"
          : mode === "custom"
            ? "支持 HTTP/HTTPS 代理地址，可在地址或下方单独填写凭据；密码保存在本地且不会回显。更换地址或用户名时，留空会清除原密码。可用接入配置的“测试”检查连接。"
            : "AI 请求将直接连接服务商；可用下方接入配置的“测试”检查连接。"}
      </p>
    </section>
  );
}
