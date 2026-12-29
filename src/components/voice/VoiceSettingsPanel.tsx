import { SettingsSelect } from "../settings/SettingsSelect";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { SpeechProfile, VoiceModelPackageStatus, VoiceSettings, VoiceSessionSnapshot } from "../../lib/voice-types";
import type { AiProviderProfileRecord } from "../../lib/types";
import { desktopApi } from "../../services/desktopApi";
import { projectMindApi } from "../../services/projectMindApi";
import { voiceApi } from "../../services/voiceApi";
import { useFeedbackStore } from "../../state/feedback-store";
import { Button, RangeInput, SectionHeader, TextField } from "../../ui/components";

import { useSettingsDraft } from "../settings/useSettingsDraft";

const DEFAULT_SETTINGS: VoiceSettings = {
  speechProfile: null,
  livePreviewEnabled: false,
  liveTranscriptionEnabled: true,
  textProfileId: null,
  translationProfileId: null,
  contextEnabled: false,
  captionLines: 4,
};

export function VoiceSettingsPanel({ open }: { open: boolean }) {
  const queryClient = useQueryClient();
  const { pushToast } = useFeedbackStore();
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [baseline, setBaseline] = useState<VoiceSettings | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = baseline !== null && JSON.stringify(settings) !== JSON.stringify(baseline);
  const [liveSession, setLiveSession] = useState<VoiceSessionSnapshot | null>(null);
  const [livePending, setLivePending] = useState(false);
  const liveBusy = useRef(false);
  const liveLoading = useRef(false);
  const liveGeneration = useRef(0);
  const liveSessionRef = useRef(liveSession);
  liveSessionRef.current = liveSession;
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  useSettingsDraft(dirty, saving || livePending);
  const [importing, setImporting] = useState(false);
  const [modelStatus, setModelStatus] = useState<VoiceModelPackageStatus | null>(null);
  const speakerModelQuery = useQuery({
    queryKey: ["voice-diarization-model"],
    queryFn: () => voiceApi.diarizationModelStatusGet(),
    enabled: open,
    retry: false,
  });
  const speakerModelStatus = speakerModelQuery.data;
  const installKey = ["voice-diarization-model-install"];
  const installQuery = useQuery({
    queryKey: installKey,
    queryFn: () => voiceApi.diarizationModelInstallStatusGet(),
    enabled: open,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchInterval: (query) => open && !query.state.error && ["downloading", "verifying"].includes(query.state.data?.phase ?? "") ? 500 : false,
    retry: false,
  });
  const [startingInstall, setStartingInstall] = useState(false);
  const installBusy = startingInstall || !installQuery.isError && ["downloading", "verifying"].includes(installQuery.data?.phase ?? "");
  const handledInstallReady = useRef(false);
  useEffect(() => {
    if (installQuery.data?.phase !== "ready") { handledInstallReady.current = false; return; }
    if (!open || handledInstallReady.current) return;
    handledInstallReady.current = true;
    void queryClient.invalidateQueries({ queryKey: ["voice-diarization-model"] });
  }, [installQuery.data?.phase, open, queryClient]);
  const [speakerModelError, setSpeakerModelError] = useState<string | null>(null);
  const displayedSpeakerError = speakerModelError
    || (speakerModelQuery.error ? String(speakerModelQuery.error) : null)
    || (!speakerModelStatus?.ready ? installQuery.data?.error || (installQuery.error ? String(installQuery.error) : null) : null);
  const [importingSpeakers, setImportingSpeakers] = useState(false);
  const [credentialProfiles, setCredentialProfiles] = useState<AiProviderProfileRecord[]>([]);
  const [testingProfile, setTestingProfile] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBaseline(null);
    setSaved(false);
    setLiveSession(null);
    liveLoading.current = true;
    setLoading(true);
    let disposed = false;
    void Promise.all([voiceApi.settingsGet(), voiceApi.snapshotGet()])
      .then(([settings, snapshot]) => { if (!disposed) { setSettings(settings); setBaseline(settings); setLiveSession(snapshot && ["recording", "paused", "ending"].includes(snapshot.phase) ? snapshot : null); } })
      .catch((error) => pushToast({ tone: "error", title: "读取语音设置失败", detail: String(error) }))
      .finally(() => { if (!disposed) { liveLoading.current = false; setLoading(false); } });
    void voiceApi.modelStatusGet()
      .then(setModelStatus)
      .catch((error) => pushToast({ tone: "error", title: "读取本地模型状态失败", detail: String(error) }));
    setSpeakerModelError(null);
    void projectMindApi.aiSettingsGet()
      .then((snapshot) => setCredentialProfiles(snapshot.profiles.filter((profile) => profile.enabled && profile.hasStoredKey)))
      .catch((error) => pushToast({ tone: "error", title: "读取密钥配置失败", detail: String(error) }));
    return () => { disposed = true; liveGeneration.current++; };
  }, [open, pushToast]);

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const listener = desktopApi.listenEvent<{ type: string }>("voice:live-state", message => {
      if (!["changed", "state"].includes(message.type) || liveBusy.current || liveLoading.current) return;
      const generation = ++liveGeneration.current;
      void Promise.all([voiceApi.settingsGet(), voiceApi.snapshotGet()]).then(([latest, snapshot]) => {
        if (!disposed && generation === liveGeneration.current) {
          if (message.type === "changed") { setSettings(current => ({ ...current, liveTranscriptionEnabled: latest.liveTranscriptionEnabled })); setBaseline(current => current && ({ ...current, liveTranscriptionEnabled: latest.liveTranscriptionEnabled })); }
          setLiveSession(snapshot && ["recording", "paused", "ending"].includes(snapshot.phase) ? snapshot : null);
        }
      }).catch(error => pushToast({ tone: "error", title: "读取语音设置失败", detail: String(error) }));
    });
    return () => { disposed = true; void listener.then(stop => stop()); };
  }, [open, pushToast]);

  async function changeLiveTranscription(enabled: boolean) {
    const session = liveSessionRef.current;
    if (session?.phase === "ending") return;
    if (!session) { setSettings(current => ({ ...current, liveTranscriptionEnabled: enabled })); return; }
    if (liveBusy.current) return;
    liveBusy.current = true;
    const generation = ++liveGeneration.current;
    setLivePending(true);
    try {
      const next = await voiceApi.liveTranscriptionSet({ sessionId: session.sessionId, expectedRevision: session.revision, enabled });
      if (generation !== liveGeneration.current) return;
      setLiveSession(next);
      setSettings(current => ({ ...current, liveTranscriptionEnabled: enabled }));
      setBaseline(current => current && ({ ...current, liveTranscriptionEnabled: enabled }));
      await desktopApi.emitEvent("voice:live-state", { origin: "settings", type: "changed", packet: { session: next, captions: null } });
    } catch (error) {
      pushToast({ tone: "error", title: "实时转写切换失败", detail: String(error) });
      try {
        const snapshot = await voiceApi.snapshotGet();
        if (generation === liveGeneration.current) setLiveSession(snapshot && ["recording", "paused", "ending"].includes(snapshot.phase) ? snapshot : null);
      } catch (refreshError) { pushToast({ tone: "error", title: "读取语音状态失败", detail: String(refreshError) }); }
    } finally { liveBusy.current = false; setLivePending(false); }
  }

  function setProfile(kind: "none" | "paraformer" | "sense_voice_onnx") {
    const speechProfile: SpeechProfile | null = kind === "none"
      ? null
      : kind === "paraformer"
        ? { kind, endpoint: "wss://dashscope.aliyuncs.com/api-ws/v1/inference", model: "paraformer-realtime-v2", credentialProfileId: null }
        : { kind, modelPackageId: "sensevoice-small-int8-2024-07-17" };
    setSettings((current) => ({ ...current, speechProfile }));
  }

  async function importModel() {
    const selected = await desktopApi.pickDirectory("选择包含模型文件的文件夹，或解压后的上一级目录");
    if (!selected) return;
    setImporting(true);
    try {
      const status = await voiceApi.modelImport(selected);
      setModelStatus(status);
      pushToast({ tone: "success", title: "本地模型已校验并导入" });
    } catch (error) {
      pushToast({ tone: "error", title: "模型导入失败", detail: String(error) });
    } finally {
      setImporting(false);
    }
  }

  async function testProfile() {
    const profile = settings.speechProfile;
    if (profile?.kind !== "paraformer" || !profile.credentialProfileId) return;
    setTestingProfile(true);
    try {
      await voiceApi.profileTest({ endpoint: profile.endpoint, credentialProfileId: profile.credentialProfileId });
      pushToast({ tone: "success", title: "Paraformer 握手与结束测试通过" });
    } catch (error) {
      pushToast({ tone: "error", title: "Paraformer 连接测试失败", detail: String(error) });
    } finally {
      setTestingProfile(false);
    }
  }

  async function importSpeakerModel() {
    setImportingSpeakers(true);
    setSpeakerModelError(null);
    try {
      const selected = await desktopApi.pickDirectory("选择包含说话人模型文件的文件夹");
      if (!selected) return;
      queryClient.setQueryData(["voice-diarization-model"], await voiceApi.diarizationModelImport(selected));
      await queryClient.invalidateQueries({ queryKey: ["voice-diarization-model"] });
      pushToast({ tone: "success", title: "说话人模型已校验并导入" });
    } catch (error) { setSpeakerModelError(String(error)); }
    finally { setImportingSpeakers(false); }
  }

  async function installSpeakerModel() {
    if (speakerModelStatus?.ready || installBusy) return;
    setStartingInstall(true);
    setSpeakerModelError(null);
    try {
      queryClient.setQueryData(installKey, await voiceApi.diarizationModelInstall());
    } catch (error) { setSpeakerModelError(String(error)); }
    finally { setStartingInstall(false); }
  }

  async function save() {
    if (!baseline || !dirty || saving) return;
    setSaving(true);
    try {
      await voiceApi.settingsUpsert(settings);
      setBaseline(settings); setSaved(true);
      try {
        const snapshot = await voiceApi.snapshotGet();
        if (snapshot) await desktopApi.emitEvent("voice:live-state", { origin: "settings", type: "changed", packet: { session: snapshot, captions: null } });
        pushToast({ tone: "success", title: "语音设置已保存" });
      } catch (error) {
        pushToast({ tone: "error", title: "设置已保存，录音状态刷新失败", detail: String(error) });
      }
    } catch (error) {
      pushToast({ tone: "error", title: "保存语音设置失败", detail: String(error) });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="grid min-h-48 place-items-center text-text-muted"><LoaderCircle className="animate-spin motion-reduce:animate-none" /></div>;
  }

  const profileLocked = liveSession?.phase === "recording" || liveSession?.phase === "ending";
  const localRecognitionManagement = <>
    <p className="text-text-muted">选择包含 model.int8.onnx、tokens.txt 和 LICENSE 的文件夹，也可选择官方压缩包解压后的上一级目录。导入时会校验固定版本的 SHA-256。</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="secondary" disabled={importing} onClick={() => void importModel()}>{importing ? "导入并校验中…" : modelStatus?.ready ? "重新导入本地模型" : "导入本地模型"}</Button>
      <Button type="button" size="sm" variant="secondary" onClick={() => void desktopApi.openExternalUrl("https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2")}>获取指定模型包</Button>
    </div>
  </>;

  return (
    <section aria-label="语音记录设置" className="settings-stack">
      <SectionHeader title="语音记录" description="选择转写方式，设置实时字幕、说话人区分和自动纪要。录音使用系统默认麦克风。" />

      <label className="grid gap-1.5 text-body text-text">
        <span className="font-medium">语音识别引擎</span>
        <SettingsSelect disabled={profileLocked} label="语音识别引擎" value={settings.speechProfile?.kind ?? "none"}
          onChange={value => setProfile(value as "none" | "paraformer" | "sense_voice_onnx")}
          options={[{value:"none",label:"仅录音（无字幕和转写）"}, {value:"paraformer",label:"Paraformer 云端实时识别"}, {value:"sense_voice_onnx",label:"SenseVoice-Small 本地识别"}]} />
      </label>

      {profileLocked ? <p className="text-ui text-text-muted">录音和保存期间无法更换识别引擎、服务地址或密钥，请先暂停录音。</p> : liveSession?.phase === "paused" ? <p className="text-ui text-text-muted">暂停时可更换识别配置，保存后从下一段录音生效。</p> : null}
      {settings.speechProfile?.kind === "paraformer" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1.5 text-body"><span className="font-medium">服务地址</span><TextField disabled={profileLocked} value={settings.speechProfile.endpoint} onChange={(event) => setSettings((current) => ({ ...current, speechProfile: { ...current.speechProfile as Extract<SpeechProfile, { kind: "paraformer" }>, endpoint: event.target.value } }))} /></label>
          <label className="grid gap-1.5 text-body"><span className="font-medium">密钥配置</span>
            <SettingsSelect disabled={profileLocked} label="密钥配置" value={String(settings.speechProfile.credentialProfileId ?? "")}
              onChange={value => setSettings(current => ({...current, speechProfile: {...current.speechProfile as Extract<SpeechProfile, {kind:"paraformer"}>, credentialProfileId: value ? Number(value) : null}}))}
              options={[{value:"",label:"请选择已保存密钥的服务商"}, ...credentialProfiles.map(profile => ({value:String(profile.id),label:profile.name + " / " + profile.defaultModel + " · 尾号 " + profile.apiKeyLast4,disabled:profile.keyReadable === false}))]} />
          </label>
          <div className="sm:col-span-2"><Button type="button" size="sm" variant="secondary" disabled={testingProfile || !settings.speechProfile.credentialProfileId}
            onClick={() => void testProfile()}>{testingProfile ? "测试中…" : "测试 Paraformer 连接"}</Button></div>
        </div>
      ) : null}

      {settings.speechProfile?.kind === "sense_voice_onnx" ? (
        <div className="settings-block border-b border-border pb-5 text-ui text-text">
          <p>{modelStatus?.detail ?? "正在检查本地模型…"}</p>
          {modelStatus?.ready ? <details className="settings-disclosure"><summary>本地模型管理</summary><div className="mt-2 grid gap-2">{localRecognitionManagement}</div></details> : localRecognitionManagement}
        </div>
      ) : null}

      {settings.speechProfile ? <label className="flex items-center gap-2 text-body text-text">
        <input type="checkbox" checked={liveSession ? liveSession.liveTranscriptionEnabled : settings.liveTranscriptionEnabled} disabled={livePending || saving || liveSession?.phase === "ending"}
          onChange={(event) => void changeLiveTranscription(event.target.checked)} />
        实时转写（关闭后录音照常，结束后补齐文字）
      </label> : null}
      {settings.speechProfile?.kind === "paraformer" ? <p className="text-ui text-text-muted">关闭实时转写后仍会上传原音补转写。</p> : null}
      {liveSession ? <p className="text-ui text-text-muted">录音中的实时转写开关立即生效。其他选项需保存。</p> : null}
      {liveSession?.phase === "ending" ? <p role="status" className="text-ui text-text-muted">音频待保存{liveSession.pauseReason ? `：${liveSession.pauseReason}` : ""}</p> : null}
      {liveSession?.phase !== "ending" && !liveSession?.recognitionReconnecting && liveSession?.liveTranscriptionDegraded ? <p role="status" className="text-ui text-text-muted">{liveSession.phase === "recording" ? "录音正常，文字稍后补齐" : "录音已暂停，文字稍后补齐"}；可手动重新开启实时转写。</p> : null}
      {liveSession?.recognitionReconnecting ? <p role="status" className="text-ui text-text-muted">转写连接中断，正在重连。{liveSession.recognitionError} {liveSession.phase === "recording" ? "双轨原音继续保存。" : liveSession.phase === "paused" ? "录音已暂停。" : "录音已停止，原音待保存。"}</p> : liveSession?.recognitionError ? <p role="alert" className="text-ui text-danger">转写已中断。{liveSession.recognitionError} {liveSession.phase === "recording" ? "双轨原音继续保存。" : liveSession.phase === "paused" ? "录音已暂停。" : "录音已停止，原音待保存。"}</p> : null}
      {settings.speechProfile?.kind === "sense_voice_onnx" ? <p className="text-ui text-text-muted">本地识别在语段确认后显示字幕。</p> : null}
      {settings.speechProfile?.kind === "paraformer" ? (
        <label className="flex items-center gap-2 text-body text-text">
          <input type="checkbox" checked={settings.livePreviewEnabled}
            onChange={(event) => setSettings((current) => ({ ...current, livePreviewEnabled: event.target.checked }))} />
          实时临时字幕预览
        </label>
      ) : null}

      <section aria-label="本地说话人模型" className="grid gap-2 border-t border-border pt-4 text-body text-text">
        <h3 className="font-medium">说话人区分</h3>
        <p className="text-text-muted">录音结束后自动区分说话人，可关联联系人。</p>
        {speakerModelStatus?.ready ? <p role="status">已启用</p> : <>
          <p className="text-ui text-text-muted">约 46 MB，仅首次下载需要联网，完成后离线使用。</p>
          {installQuery.data?.phase === "downloading" ? <div role="status" className="grid gap-1">
            <p>正在下载…{installQuery.data.totalBytes > 0 ? " " + Math.min(100, Math.floor(installQuery.data.downloadedBytes / installQuery.data.totalBytes * 100)) + "%" : ""}（{(installQuery.data.downloadedBytes / 1_000_000).toFixed(1)} MB{installQuery.data.totalBytes > 0 ? " / " + (installQuery.data.totalBytes / 1_000_000).toFixed(1) + " MB" : ""}）</p>
            <progress aria-label="说话人模型下载进度" className="w-full accent-[var(--color-accent)]" value={installQuery.data.downloadedBytes} max={Math.max(1, installQuery.data.totalBytes)} />
          </div> : installQuery.data?.phase === "verifying" ? <p role="status">正在校验并启用…</p> : installQuery.data?.phase === "ready" && speakerModelQuery.isFetching ? <p role="status">正在确认启用状态…</p> : null}
          {!installBusy && (installQuery.data?.phase !== "ready" || !speakerModelQuery.isFetching && !speakerModelQuery.isError) ? <div><Button type="button" size="sm" variant="secondary" disabled={speakerModelQuery.isPending || installQuery.isPending || importingSpeakers} onClick={() => void installSpeakerModel()}>{installQuery.data?.phase === "ready" ? "重新准备" : installQuery.data?.phase === "failed" || speakerModelError || installQuery.isError ? "重试下载" : "下载并启用"}</Button></div> : null}
          {speakerModelQuery.isError ? <div><Button type="button" size="sm" variant="secondary" onClick={() => void speakerModelQuery.refetch()}>重新检查</Button></div> : null}
        </>}
        {displayedSpeakerError ? <p role="alert" className="text-caption text-danger">{displayedSpeakerError}</p> : null}
        <details className="settings-disclosure">
          <summary className="cursor-pointer">高级选项</summary>
          <div className="mt-2 grid gap-2">
            <p>无需联网时，可选择已有说话人模型包所在的文件夹，由应用校验并导入。</p>
            <p>确认联系人后，声音特征仅保存在当前工作区，供后续自动匹配。无法确认时保持匿名。</p>
            <div><Button type="button" size="sm" variant="secondary" disabled={importingSpeakers || installBusy} onClick={() => void importSpeakerModel()}>{importingSpeakers ? "导入中…" : "从本地导入"}</Button></div>
          </div>
        </details>
      </section>

      <label className="grid gap-1.5 text-body text-text">
        <span className="font-medium">会议纪要和 AI 标题模型</span>
        <SettingsSelect label="会议纪要和 AI 标题模型" value={String(settings.textProfileId ?? "")}
          onChange={value => setSettings(current => ({...current,textProfileId:value ? Number(value) : null}))}
          options={[{value:"",label:"不自动生成纪要"}, ...credentialProfiles.filter(profile => profile.supportsText).map(profile => ({value:String(profile.id),label:profile.name + " · " + profile.defaultModel + (profile.keyReadable === false ? " · 密钥需更新" : ""),disabled:profile.keyReadable === false}))]} />
        <span className="text-ui text-text-muted">选择已配置的文本模型。每录制约 15 分钟更新一次，结束时生成最终纪要，并覆盖当前标题。</span>
      </label>

      <details className="settings-disclosure"><summary>字幕与识别偏好</summary><div className="settings-block">
      <label className="grid gap-1.5 text-body text-text">
        <span className="font-medium">字幕行数</span>
        <RangeInput min={2} max={8} value={settings.captionLines} onChange={(event) => setSettings((current) => ({ ...current, captionLines: Number(event.target.value) }))} />
        <span className="text-text-muted">{settings.captionLines} 行</span>
      </label>

      <label className="flex items-center gap-2 text-body text-text">
        <input type="checkbox" checked={settings.contextEnabled} onChange={(event) => setSettings((current) => ({ ...current, contextEnabled: event.target.checked }))} />
        识别时参考当前工作区内容
      </label>

      </div></details>
      <div className="flex flex-wrap items-center justify-end gap-2"><span role="status" className="mr-auto text-ui text-text-muted">{!baseline ? "设置读取失败，无法保存" : dirty ? "有未保存的更改" : saved ? "已保存" : "更改后点击保存"}</span><Button size="sm" disabled={!dirty || saving || livePending} onClick={() => { if (baseline) setSettings(baseline); setSaved(false); }}>取消更改</Button><Button size="sm" variant="primary" disabled={!dirty || !baseline || saving || livePending} onClick={() => void save()}>{saving ? "保存中…" : "保存设置"}</Button></div>
    </section>
  );
}
