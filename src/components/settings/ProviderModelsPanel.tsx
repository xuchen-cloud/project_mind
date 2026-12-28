import { Textarea } from "../../ui/shadcn/textarea";
import { SettingsSelect } from "./SettingsSelect";
import { useSettingsDraft } from "./useSettingsDraft";
import { useState, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { bindingForCapability, isAiCapabilityConfigured } from "../../lib/ai";
import { AI_CAPABILITY_OPTIONS, AI_PROVIDER_FAMILY_OPTIONS } from "../../lib/constants";
import { enqueueAndWait, profileTestJobInput, readProfileTestJobResult } from "../../lib/aiJobs";
import { queryKeys } from "../../lib/queryKeys";
import { getErrorMessage } from "../../lib/errors";
import type {
  AiCapability,
  AiProviderFamily,
  AiProviderSaveInput,
  AiSettingsSnapshot,
} from "../../lib/types";
import { projectMindApi } from "../../services/projectMindApi";
import { Button, TextField, SectionHeader, Dialog } from "../../ui/components";
import { settingsFieldClassName, settingsFieldLabelClassName } from "./shared";
import { AiNetworkSettingsPanel } from "./AiNetworkSettingsPanel";
import { HomeSidebarList } from "../home/HomeSidebarList";
import { affectedUses, parseModelIds, providerSaveDraft } from "./provider-models";
export function ProviderModelsPanel({ snapshot }: { snapshot: AiSettingsSnapshot }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<AiProviderSaveInput | null>(null);
  const [filter, setFilter] = useState("");
  const [paste, setPaste] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<"provider" | "binding" | "execution" | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<number | null>(null);
  const [results, setResults] = useState<Record<number, string>>({});
  const [available, setAvailable] = useState<string[]>([]);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [confirmation, setConfirmation] = useState<AiProviderSaveInput | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);
  const groups = new Map<number, typeof snapshot.profiles>();
  for (const model of snapshot.profiles) {
    const id = model.providerId ?? model.id;
    const existing = groups.get(id);
    if (existing) existing.push(model);
    else groups.set(id, [model]);
  }
  const initial = draft?.providerId ? groups.get(draft.providerId) ?? [] : [];
  const changed = !!draft && JSON.stringify(draft) !== JSON.stringify(providerSaveDraft(initial));
  const pendingModels = !!(paste.trim() || selectedModels.length);
  useSettingsDraft(!!draft && (changed || pendingModels), busy);
  const change = (next: AiProviderSaveInput) => {
    setSaved(null);
    setError("");
    setFilter("");
    if (
      !draft ||
      next.providerId !== draft.providerId ||
      next.baseUrl !== draft?.baseUrl ||
      next.providerFamily !== draft?.providerFamily ||
      next.apiKey !== draft?.apiKey
    ) {
      setAvailable([]);
      setSelectedModels([]);
    }
    setDraft(next);
    setResults({});
    setConfirmation(null);
  };
  const save = async (input: AiProviderSaveInput) => {
    setBusy(true);
    setSaved(null);
    setError("");
    try {
      const next = await projectMindApi.aiProviderSave(input);
      client.setQueryData(queryKeys.aiSettings, next);
      setDraft(null);
      setSaved("provider");
      setConfirmation(null);
    } catch (e) {
      setError(getErrorMessage(e, "保存失败，草稿已保留"));
    } finally {
      setBusy(false);
    }
  };
  const requestSave = (input: AiProviderSaveInput) => {
    const removed = snapshot.profiles.filter(
      (p) => (p.providerId ?? p.id) === input.providerId && !input.models.some((m) => m.id === p.id),
    );
    const disabled = snapshot.profiles.filter(
      (p) => p.enabled && input.models.some((m) => m.id === p.id && !m.enabled),
    );
    if (removed.length || disabled.length || affectedUses(snapshot, input).length) setConfirmation(input);
    else void save(input);
  };
  const test = async (index: number, image = false) => {
    if (!draft || draft.apiKey === "") return;
    const target = draft;
    const model = target.models[index];
    const { name, providerFamily, baseUrl, apiKey } = target;
    setTesting(index);
    try {
      const result = readProfileTestJobResult(
        await enqueueAndWait(
          profileTestJobInput({
            name,
            providerFamily,
            baseUrl,
            apiKey,
            ...model,
            id: model.id ?? target.expectedModels?.[0]?.id,
            testImage: image,
          }),
        ),
      );
      setResults((current) => ({ ...current, [index]: result.message }));
    } catch (e) {
      setResults((current) => ({ ...current, [index]: getErrorMessage(e, "测试失败") }));
    } finally {
      setTesting(null);
    }
  };
  const bind = async (capability: AiCapability, value: string) => {
    setBusy(true);
    setSaved(null);
    setError("");
    try {
      const binding = await projectMindApi.aiBindingUpsert({
        capability,
        useDefault: value === "follow",
        profileId: value && value !== "follow" ? Number(value) : null,
      });
      client.setQueryData<AiSettingsSnapshot>(queryKeys.aiSettings, (current) => {
        if (!current) return current;
        const updated = {
          ...current,
          bindings: [...current.bindings.filter((b) => b.capability !== capability), binding],
        };
        return {
          ...updated,
          hasUsableDefault: isAiCapabilityConfigured(updated, "default"),
          hasUsableImageDefault: isAiCapabilityConfigured(updated, "image_default"),
        };
      });
      setSaved("binding");
    } catch (e) {
      setError(getErrorMessage(e, "保存用途失败"));
    } finally {
      setBusy(false);
    }
  };
  const addModels = (ids: string[]) => {
    if (!draft) return;
    const existing = new Set(draft.models.map((m) => m.defaultModel.trim()));
    const added = ids.filter((id) => !existing.has(id));
    if (!added.length) {
      setError("这些模型已经在列表中");
      return;
    }
    change({
      ...draft,
      models: [
        ...draft.models,
        ...added.map((defaultModel) => ({
          defaultModel,
          supportsText: true,
          supportsImage: false,
          supportsFile: false,
          enabled: true,
        })),
      ],
    });
    setAvailable([]);
    setSelectedModels([]);
    setPaste("");
  };
  const query = filter.trim().toLowerCase();
  const matches = (model: AiSettingsSnapshot["profiles"][number]) =>
    [model.name, model.defaultModel].some((value) => value.toLowerCase().includes(query));
  const changedModels = confirmation
    ? snapshot.profiles
        .filter((old) => {
          if ((old.providerId ?? old.id) !== confirmation.providerId) return false;
          const next = confirmation.models.find((m) => m.id === old.id);
          return (
            !next ||
            (old.enabled && !next.enabled) ||
            (old.supportsImage && !next.supportsImage) ||
            (old.supportsText && !next.supportsText) ||
            old.providerFamily !== confirmation.providerFamily
          );
        })
        .map((model) => model.defaultModel)
    : [];
  const impact = confirmation ? affectedUses(snapshot, confirmation) : [];
  const keyRequired = draft?.apiKey !== undefined && !draft.apiKey.trim();
  const canSave =
    draft &&
    draft.name.trim() &&
    draft.baseUrl.trim() &&
    !keyRequired &&
    draft.models.length > 0 &&
    draft.models.every((m) => m.defaultModel.trim());
  return (
    <div className="settings-stack model-settings">
      <section aria-label="服务商与模型" className="grid gap-3">
        <SectionHeader
          title="AI 模型配置"
          description="每个服务商只需填写一次地址和密钥。添加模型后，在下方选择各项功能使用的模型。"
          actions={
            !draft && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  change(providerSaveDraft([]));
                  setPaste("");
                }}
              >
                添加服务商
              </Button>
            )
          }
        />
        {saved === "provider" && <p role="status" className="text-ui text-success">服务商与模型已更新</p>}
        {error && (
          <p ref={errorRef} role="alert" className="text-body text-danger">
            {error}
          </p>
        )}
        {!draft && snapshot.profiles.length > 5 && (
          <TextField
            type="search"
            aria-label="搜索服务商或模型"
            placeholder="搜索服务商或模型"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
        {!draft && query && !snapshot.profiles.some(matches) && (
          <p className="text-body text-text-soft">没有匹配的服务商或模型</p>
        )}
        {!draft &&
          [...groups]
            .filter(([, models]) => models.some(matches))
            .map(([id, models]) => (
              <div key={id} className="model-settings__provider">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-body font-medium">
                      {models[0].name}{" "}
                      <span className="ml-2 text-ui text-text-soft">{models.length} 个模型</span>
                    </h3>
                    <p className="mt-1 text-ui text-text-muted">
                      {models[0].baseUrl}{" "}
                      {models[0].keyReadable === false && <span className="text-danger"> · 密钥需更新</span>}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      change(providerSaveDraft(models));
                      setPaste("");
                    }}
                  >
                    编辑连接与模型
                  </Button>
                </div>
                <ul className="mt-2 grid gap-1">
                  {models.filter(matches).map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center gap-2 text-ui">
                      <span>{m.defaultModel}</span>
                      <span className="text-text-soft">
                        {!m.enabled
                          ? "已停用"
                          : [m.supportsText && "文本", m.supportsImage && "图片", m.supportsFile && "文件"]
                              .filter(Boolean)
                              .join("、")}
                      </span>
                      <Button
                        variant="danger"
                        className="ml-auto"
                        size="sm"
                        aria-label={"删除模型 " + m.defaultModel}
                        disabled={busy}
                        onClick={() => {
                          const next = providerSaveDraft(models);
                          requestSave({ ...next, models: next.models.filter((model) => model.id !== m.id) });
                        }}
                      >
                        删除
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
        {!groups.size && !draft && (
          <p className="text-body text-text-soft">添加服务商后，可在同一连接下使用多个模型。</p>
        )}
        {draft && (
          <fieldset
            disabled={busy || testing !== null}
            className="grid min-w-0 gap-3 border-t border-border pt-3"
          >
            <legend className="pr-2 text-body font-medium">
              {draft.providerId ? "编辑服务商" : "添加服务商"}
              {(changed || pendingModels) && <span role="status" className="ml-3 text-ui text-text-muted">有未保存的更改</span>}
            </legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={settingsFieldClassName}>
                <span className={settingsFieldLabelClassName}>连接名称</span>
                <TextField value={draft.name} onChange={(e) => change({ ...draft, name: e.target.value })} />
              </label>
              <label className={settingsFieldClassName}>
                <span className={settingsFieldLabelClassName}>协议</span>
                <SettingsSelect label="协议" value={draft.providerFamily} options={AI_PROVIDER_FAMILY_OPTIONS}
                  onChange={value => change({
                    ...draft,
                    providerFamily: value as AiProviderFamily,
                    baseUrl: AI_PROVIDER_FAMILY_OPTIONS.find(o => o.value === value)?.baseUrl ?? "",
                    apiKey: "",
                  })} />
              </label>
              <label className={settingsFieldClassName}>
                <span className={settingsFieldLabelClassName}>服务地址</span>
                <TextField
                  value={draft.baseUrl}
                  onChange={(e) => change({ ...draft, baseUrl: e.target.value, apiKey: "" })}
                />
              </label>
              <label className={settingsFieldClassName}>
                <span className={settingsFieldLabelClassName}>API 密钥</span>
                <TextField
                  type="password"
                  autoComplete="off"
                  value={draft.apiKey ?? ""}
                  placeholder={draft.apiKey === undefined ? "留空保留已保存密钥" : "请输入此地址的密钥"}
                  onChange={(e) =>
                    change({
                      ...draft,
                      apiKey:
                        !e.target.value &&
                        draft.providerId &&
                        draft.baseUrl === groups.get(draft.providerId)?.[0]?.baseUrl &&
                        draft.providerFamily === groups.get(draft.providerId)?.[0]?.providerFamily
                          ? undefined
                          : e.target.value,
                    })
                  }
                />
              </label>
            </div>
            {draft.apiKey === "" && (
              <p className="text-ui text-text-soft">新连接或地址、协议变更后，请重新输入密钥。</p>
            )}
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-body font-medium">模型列表</h3>
              <Button
                size="sm"
                onClick={() =>
                  change({
                    ...draft,
                    models: [
                      ...draft.models,
                      {
                        defaultModel: "",
                        supportsText: true,
                        supportsImage: false,
                        supportsFile: false,
                        enabled: true,
                      },
                    ],
                  })
                }
              >
                添加模型
              </Button>
            </div>
            {draft.models.map((model, index) => (
              <div key={model.id ?? `new-${index}`} className="grid gap-2 border-t border-border pt-3">
                <label className={settingsFieldClassName}>
                  <span className={settingsFieldLabelClassName}>模型 ID</span>
                  <TextField
                    value={model.defaultModel}
                    onChange={(e) =>
                      change({
                        ...draft,
                        models: draft.models.map((m, i) =>
                          i === index ? { ...m, defaultModel: e.target.value } : m,
                        ),
                      })
                    }
                  />
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  {(
                    [
                      ["supportsText", "文本"],
                      ["supportsImage", "图片"],
                      ["supportsFile", "文件"],
                      ["enabled", "启用"],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-1 text-ui">
                      <input
                        type="checkbox"
                        checked={model[key]}
                        onChange={(e) =>
                          change({
                            ...draft,
                            models: draft.models.map((m, i) =>
                              i === index ? { ...m, [key]: e.target.checked } : m,
                            ),
                          })
                        }
                      />
                      {label}
                    </label>
                  ))}
                  <Button
                    size="sm"
                    disabled={!canSave || !model.supportsText}
                    onClick={() => void test(index)}
                  >
                    {testing === index ? "测试中…" : "测试文本"}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!canSave || !model.supportsImage}
                    onClick={() => void test(index, true)}
                  >
                    测试图片
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => change({ ...draft, models: draft.models.filter((_, i) => i !== index) })}
                  >
                    移除模型
                  </Button>
                </div>
                {results[index] && (
                  <p role="status" className="text-ui text-text-soft">
                    {results[index]}
                  </p>
                )}
              </div>
            ))}
            {draft.models.length > 0 && (
              <p className="text-ui text-text-soft">测试会向服务商发送示例请求，可能产生费用。</p>
            )}
            <div className="grid gap-2">
              <Button
                size="sm"
                disabled={keyRequired || !draft.baseUrl.trim()}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  setAvailable([]);
                  setSelectedModels([]);
                  try {
                    const ids = await projectMindApi.aiProviderModels({
                      profileId: draft.expectedModels?.[0]?.id,
                      providerFamily: draft.providerFamily,
                      baseUrl: draft.baseUrl,
                      apiKey: draft.apiKey,
                    });
                    setAvailable(ids);
                    if (!ids.length) setError("服务商没有返回模型，请手动添加。");
                  } catch (e) {
                    setError(getErrorMessage(e, "获取模型失败，可继续手动添加"));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                从服务商获取模型列表
              </Button>
              {available.length > 0 && (
                <div className="grid gap-1">
                  <div className="model-settings__available">
                    <HomeSidebarList label="可添加的模型">
                      {available.map((id) => (
                        <label key={id} className="flex gap-2 text-ui">
                          <input
                            type="checkbox"
                            disabled={draft.models.some((m) => m.defaultModel.trim() === id)}
                            checked={selectedModels.includes(id)}
                            onChange={(e) =>
                              setSelectedModels(
                                e.target.checked
                                  ? [...selectedModels, id]
                                  : selectedModels.filter((m) => m !== id),
                              )
                            }
                          />
                          {id}
                        </label>
                      ))}
                    </HomeSidebarList>
                  </div>
                  <Button
                    size="sm"
                    disabled={!selectedModels.length}
                    onClick={() => addModels(selectedModels)}
                  >
                    添加所选模型
                  </Button>
                </div>
              )}
            </div>
            <label className={settingsFieldClassName}>
              <span className={settingsFieldLabelClassName}>批量添加模型（每行一个 ID）</span>
              <Textarea data-appearance="layout"
                className="rounded-[var(--radius-8)] border border-border bg-bg p-2 text-body"
                rows={3}
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={!paste.trim()} onClick={() => addModels(parseModelIds(paste))}>
                添加到模型列表
              </Button>
              {pendingModels && <p className="self-center text-ui text-text-muted">请先将已选或粘贴的模型添加到列表。</p>}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
              {draft.providerId && (
                <Button size="sm" variant="danger" className="mr-auto" onClick={() => requestSave({ ...draft, models: [] })}>
                  删除服务商
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => {
                  setDraft(null);
                  setError("");
                  setConfirmation(null);
                }}
              >
                取消
              </Button>
              <Button size="sm" variant="primary" disabled={!canSave || !changed || pendingModels} onClick={() => requestSave(draft)}>
                保存连接
              </Button>
            </div>
          </fieldset>
        )}
        {confirmation && (
          <Dialog bodyClassName="settings-form-body"
            open
            title={confirmation.models.length ? "确认模型变更" : "删除服务商及其模型"}
            onClose={() => {
              if (!busy) setConfirmation(null);
            }}
          >
            <div role="alertdialog" aria-label="确认删除或停用模型" className="grid gap-3 text-body">
              <p>
                {confirmation.models.length
                  ? "本次变更会影响「" + confirmation.name + "」的 " + changedModels.join("、") + "。"
                  : "将删除「" +
                    confirmation.name +
                    "」的全部模型和已保存密钥，包括 " +
                    changedModels.join("、") +
                    "。"}
              </p>
              {impact.length > 0 && (
                <div>
                  <p>以下用途将停止使用这些模型</p>
                  <ul className="mt-2 list-disc pl-5">
                    {impact.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-ui text-text-muted">
                历史对话会保留。使用已移除模型的会话下次发送前需要重选模型。语音记录中对已移除模型的引用也会清除。
              </p>
              <div className="flex justify-end gap-2">
                <Button size="sm" disabled={busy} onClick={() => setConfirmation(null)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onClick={() => {
                    setConfirmation(null);
                    void save(confirmation);
                  }}
                >
                  确认并保存
                </Button>
              </div>
            </div>
          </Dialog>
        )}
      </section>
      <section className="grid gap-4" aria-label="默认用途">
        <div className="settings-row">
          <h3>默认用途</h3>
          <span role="status" className="text-ui text-text-muted">{saved === "binding" ? "默认用途已自动保存" : "选择后自动保存"}</span>
        </div>
        {AI_CAPABILITY_OPTIONS.map((o) => {
          const binding = bindingForCapability(snapshot, o.value);
          const effective = binding.useDefault ? bindingForCapability(snapshot, "default") : binding;
          const resolved = snapshot.profiles.find((p) => p.id === effective.profileId);
          const compatible = (m: AiSettingsSnapshot["profiles"][number]) =>
            m.enabled &&
            m.supportsText &&
            (o.value !== "image_default" || m.supportsImage) &&
            (o.value !== "assistant_default" || m.providerFamily === "openai_compatible");
          const active = isAiCapabilityConfigured(snapshot, o.value);
          const hint = active
            ? binding.useDefault
              ? "当前使用 " + resolved?.name + " / " + resolved?.defaultModel
              : ""
            : resolved?.keyReadable === false
              ? "密钥不可读，请编辑服务商并更新密钥"
              : binding.useDefault
                ? "通用模型不可用，可在会话中单独选模型"
                : binding.profileId
                  ? "原模型不可用，请重新选择"
                  : "";
          return (
            <label key={o.value} className="model-settings__binding">
              <span className="text-body">
                {o.label}
                <span className="mt-1 block text-ui text-text-soft">
                  {
                    {
                      default: "文本处理与资料自动整理",
                      image_default: "识别图片、提取文字",
                      assistant_default: "新对话使用，可在会话内切换",
                    }[o.value]
                  }
                </span>
              </span>
              <span className="min-w-0">
                <SettingsSelect label={o.label} disabled={busy}
                  value={binding.useDefault ? "follow" : String(binding.profileId ?? "")}
                  onChange={value => void bind(o.value, value)}
                  options={[
                    {value: "", label: "关闭"},
                    ...(o.value === "assistant_default" ? [{value: "follow", label: "跟随通用默认模型"}] : []),
                    ...(binding.profileId && (!resolved || !compatible(resolved))
                      ? [{value: String(binding.profileId), label: "原模型不可用", disabled: true}] : []),
                    ...[...groups.values()].flatMap(models => models.filter(compatible).map(model => ({
                      group: model.name, value: String(model.id), disabled: model.keyReadable === false,
                      label: model.defaultModel + (model.keyReadable === false ? " · 密钥需更新" : ""),
                    }))),
                  ]} />
                {hint && <span className="mt-1 block text-ui text-text-muted">{hint}</span>}
              </span>
            </label>
          );
        })}
      </section>
      <details className="settings-disclosure">
        <summary>高级设置 · 网络与并发</summary>
        <div className="settings-block">
          <AiNetworkSettingsPanel network={snapshot.network} />
          <label className={settingsFieldClassName}>
            <span className={settingsFieldLabelClassName}>并发任务</span>
            <span role="status" className="text-ui text-text-muted">{saved === "execution" ? "并发设置已自动保存" : "选择后自动保存"}</span>
            <SettingsSelect label="并发任务" disabled={busy} value={String(snapshot.execution.maxConcurrency)}
              options={[1, 2, 3, 4].map(n => ({value: String(n), label: n === 1 ? "串行" : n + " 个任务"}))}
              onChange={async (value) => {
                setBusy(true);
                setError("");
                setSaved(null);
                try {
                  const execution = await projectMindApi.aiExecutionSettingsUpsert({
                    maxConcurrency: Number(value) as 1 | 2 | 3 | 4,
                  });
                  client.setQueryData<AiSettingsSnapshot>(
                    queryKeys.aiSettings,
                    (current) => current && { ...current, execution },
                  );
                  setSaved("execution");
                } catch (e) {
                  setError(getErrorMessage(e, "保存并发设置失败"));
                } finally {
                  setBusy(false);
                }
              }}
            />
          </label>
        </div>
      </details>
    </div>
  );
}
