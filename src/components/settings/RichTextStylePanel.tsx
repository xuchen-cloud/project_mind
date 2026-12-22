import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, LoaderCircle, RotateCcw } from "lucide-react";

import {
  buildRichTextStyleInlineCssVariables,
  cloneRichTextStyleSettings,
  createPresetFontSelection,
  createSystemFontSelection,
  DEFAULT_RICH_TEXT_STYLE_SETTINGS,
  isRichTextFontPreset,
  RICH_TEXT_FONT_PRESET_OPTIONS,
} from "../../lib/richTextStyle";
import type { RichTextFontSelection, RichTextStyleSettings } from "../../lib/types";
import { desktopApi } from "../../services/desktopApi";
import { projectMindApi } from "../../services/projectMindApi";
import { useFeedbackStore } from "../../state/feedback-store";
import {
  Button,
  EmptyState,
  SectionHeader,
  TextField,
} from "../../ui/components";
import {
  settingsFieldClassName,
  settingsFieldLabelClassName,
  settingsSelectClassName,
} from "./shared";

import { EDITOR_STYLE_PRESETS } from "./style-presets";
import "./editor-appearance.css";

interface RichTextStylePanelProps {
  open: boolean;
}

export function RichTextStylePanel({ open }: RichTextStylePanelProps) {
  const queryClient = useQueryClient();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const { pushToast, setStatus } = useFeedbackStore();
  const richTextStyleQuery = useQuery({
    queryKey: ["rich-text-style"],
    queryFn: projectMindApi.richTextStyleGet,
    enabled: open,
    refetchOnWindowFocus: false,
  });
  const systemFontFamiliesQuery = useQuery({
    queryKey: ["desktop-system-font-families"],
    queryFn: desktopApi.listSystemFontFamilies,
    enabled: open && advancedOpen,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });

  const [draft, setDraft] = useState<RichTextStyleSettings>(DEFAULT_RICH_TEXT_STYLE_SETTINGS);
  const lastSnapshotSignatureRef = useRef<string>("");

  const snapshot = richTextStyleQuery.data ?? DEFAULT_RICH_TEXT_STYLE_SETTINGS;
  const snapshotSignature = useMemo(() => styleSignature(snapshot), [snapshot]);
  const draftSignature = useMemo(() => styleSignature(draft), [draft]);
  const isDirty = draftSignature !== snapshotSignature;
  const systemFontFamilies = useMemo(
    () =>
      mergeSystemFontFamilies(systemFontFamiliesQuery.data ?? [], [
        draft.body.fontFamily,
        draft.headings.fontFamily,
        draft.list.fontFamily,
      ]),
    [draft.body.fontFamily, draft.headings.fontFamily, draft.list.fontFamily, systemFontFamiliesQuery.data],
  );

  useEffect(() => {
    if (!open) {
      lastSnapshotSignatureRef.current = "";
      setAdvancedOpen(false);
      return;
    }

    if (snapshotSignature === lastSnapshotSignatureRef.current) {
      return;
    }

    const previousSignature = lastSnapshotSignatureRef.current;
    lastSnapshotSignatureRef.current = snapshotSignature;
    setDraft((current) => !previousSignature || styleSignature(current) === previousSignature
      ? cloneRichTextStyleSettings(snapshot) : current);
  }, [open, snapshot, snapshotSignature]);

  const saveMutation = useMutation({
    mutationFn: projectMindApi.richTextStyleUpsert,
    onSuccess: (nextSettings, submitted) => {
      queryClient.setQueryData(["rich-text-style"], nextSettings);
      lastSnapshotSignatureRef.current = styleSignature(nextSettings);
      setDraft((current) =>
        styleSignature(current) === styleSignature(submitted)
          ? cloneRichTextStyleSettings(nextSettings)
          : current,
      );
    },
    onError: (error) => {
      setStatus({ tone: "error", label: "Error", message: "保存富文本排版设置失败" });
      pushToast({ tone: "error", title: "保存富文本排版设置失败", detail: String(error) });
    },
  });

  const selectedPreset = EDITOR_STYLE_PRESETS.find((preset) => styleSignature(preset.settings) === draftSignature);

  if (richTextStyleQuery.isLoading && !richTextStyleQuery.data) {
    return (
      <div className="flex min-h-[32rem] items-center justify-center gap-2 text-body text-text-soft">
        <LoaderCircle className="spin" size={16} />
        正在加载富文本样式...
      </div>
    );
  }

  if (richTextStyleQuery.isError && !richTextStyleQuery.data) {
    return (
      <div className="flex min-h-[32rem] items-center justify-center">
        <EmptyState
          title="富文本样式暂时不可用"
          text="读取本地排版设置失败。可以重试一次，或稍后再打开。"
          action={
            <Button type="button" variant="secondary" onClick={() => richTextStyleQuery.refetch()}>
              重新加载
            </Button>
          }
          className="w-full max-w-lg"
        />
      </div>
    );
  }

  return (
    <section className="editor-appearance grid gap-3" aria-label="笔记排版">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body font-semibold text-text">笔记排版</h3>
        <span className="text-ui text-text-muted" role="status">
          {saveMutation.isPending ? "正在应用…" : isDirty ? "预览中 · 尚未应用" : "已应用"}
          {" · "}{selectedPreset?.label ?? "自定义"}
        </span>
      </div>
      <div className="editor-appearance__choices">
        <div className="grid content-start gap-2" role="group" aria-label="排版模板">
          {EDITOR_STYLE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              aria-pressed={selectedPreset?.id === preset.id}
              disabled={saveMutation.isPending}
              className="editor-appearance__preset"
              onClick={() => setDraft(cloneRichTextStyleSettings(preset.settings))}
            >
              <span className="flex items-center justify-between gap-2 text-body font-medium">
                {preset.label}{selectedPreset?.id === preset.id ? <Check size={14} aria-hidden="true" /> : null}
              </span>
              <span className="text-ui text-text-soft">{preset.description}</span>
            </button>
          ))}
          {!selectedPreset ? <p className="text-ui text-text-muted">自定义 · 当前已调整的排版</p> : null}
        </div>
        <div className="editor-appearance__preview" aria-label="实时预览">
          <div className="mb-2 text-ui text-text-soft">实时预览</div>
          <div
            className="rich-editor__surface min-h-0 bg-transparent"
            style={{ ...buildRichTextStyleInlineCssVariables(draft), minHeight: 0, padding: 0 }}
          >
            <h1>春季展览计划</h1>
            <p>周五前确认场地，预留两天布展。</p>
            <h2>本周安排</h2>
            <ul><li>核对参展名单</li><li>确认灯光方案</li></ul>
            <h3>场地记录</h3>
            <h4>展厅入口</h4>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui text-text-soft">应用后更新所有笔记的排版。</p>
        <div className="flex gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={!isDirty || saveMutation.isPending}
            onClick={() => { setDraft(cloneRichTextStyleSettings(snapshot)); saveMutation.reset(); }}>
            <RotateCcw size={13} />恢复已保存
          </Button>
          <Button type="button" size="sm" disabled={!isDirty || saveMutation.isPending}
            onClick={() => saveMutation.mutate(cloneRichTextStyleSettings(draft))}>
            {saveMutation.isPending ? <LoaderCircle className="spin" size={13} /> : null}应用排版
          </Button>
        </div>
      </div>
      {saveMutation.isError ? <p role="alert" className="text-ui text-danger">应用失败，已保留当前草稿，请重试。</p> : null}
      <div className="border-t border-border pt-2">
        <button type="button" className="editor-appearance__advanced-toggle" aria-expanded={advancedOpen}
          aria-controls="editor-appearance-advanced" onClick={() => setAdvancedOpen((value) => !value)}>
          <span>高级设置</span><span className="text-ui text-text-soft">字体、字号与间距</span>
          <ChevronDown size={14} className="editor-appearance__chevron" />
        </button>
        <div id="editor-appearance-advanced" className="editor-appearance__advanced" data-open={advancedOpen} aria-hidden={!advancedOpen} inert={!advancedOpen}>
          <div className="editor-appearance__advanced-inner">
            <fieldset disabled={saveMutation.isPending} className="grid min-w-0 gap-4 pt-3">
          <StyleSectionCard eyebrow="Reading" title="正文" description="连续阅读的排版基准">
            <div className="grid gap-2.5">
              <CompactFieldRow>
                <FontSelectionField
                  label="字体"
                  value={draft.body.fontFamily}
                  systemFontFamilies={systemFontFamilies}
                  systemFontsState={systemFontFamiliesQuery.status}
                  onChange={(fontFamily) =>
                    setDraft((current) => ({
                      ...current,
                      body: { ...current.body, fontFamily },
                    }))
                  }
                />
                <NumericField
                  label="字号"
                  value={draft.body.fontSizePx}
                  min={12}
                  max={28}
                  step={1}
                  suffix="px"
                  onChange={(fontSizePx) =>
                    setDraft((current) => ({
                      ...current,
                      body: { ...current.body, fontSizePx },
                    }))
                  }
                />
                <NumericField
                  label="行距"
                  value={draft.body.lineHeight}
                  min={1}
                  max={2.4}
                  step={0.05}
                  onChange={(lineHeight) =>
                    setDraft((current) => ({
                      ...current,
                      body: { ...current.body, lineHeight },
                    }))
                  }
                />
              </CompactFieldRow>

              <NumericPairField
                label="段落间距"
                firstLabel="段前"
                firstValue={draft.body.paragraphSpacingBeforePx}
                secondLabel="段后"
                secondValue={draft.body.paragraphSpacingAfterPx}
                min={0}
                max={48}
                step={1}
                suffix="px"
                onFirstChange={(paragraphSpacingBeforePx) =>
                  setDraft((current) => ({
                    ...current,
                    body: { ...current.body, paragraphSpacingBeforePx },
                  }))
                }
                onSecondChange={(paragraphSpacingAfterPx) =>
                  setDraft((current) => ({
                    ...current,
                    body: { ...current.body, paragraphSpacingAfterPx },
                  }))
                }
              />
            </div>
          </StyleSectionCard>

          <StyleSectionCard eyebrow="Hierarchy" title="标题层级" description="四级标题共用字体、行距与段距">
            <div className="grid gap-2.5">
              <CompactFieldRow className="md:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
                <FontSelectionField
                  label="字体"
                  value={draft.headings.fontFamily}
                  systemFontFamilies={systemFontFamilies}
                  systemFontsState={systemFontFamiliesQuery.status}
                  onChange={(fontFamily) =>
                    setDraft((current) => ({
                      ...current,
                      headings: { ...current.headings, fontFamily },
                    }))
                  }
                />
                <NumericField
                  label="行距"
                  value={draft.headings.lineHeight}
                  min={1}
                  max={2.4}
                  step={0.05}
                  onChange={(lineHeight) =>
                    setDraft((current) => ({
                      ...current,
                      headings: { ...current.headings, lineHeight },
                    }))
                  }
                />
              </CompactFieldRow>

              <NumericPairField
                label="标题段落间距"
                firstLabel="段前"
                firstValue={draft.headings.paragraphSpacingBeforePx}
                secondLabel="段后"
                secondValue={draft.headings.paragraphSpacingAfterPx}
                min={0}
                max={48}
                step={1}
                suffix="px"
                onFirstChange={(paragraphSpacingBeforePx) =>
                  setDraft((current) => ({
                    ...current,
                    headings: { ...current.headings, paragraphSpacingBeforePx },
                  }))
                }
                onSecondChange={(paragraphSpacingAfterPx) =>
                  setDraft((current) => ({
                    ...current,
                    headings: { ...current.headings, paragraphSpacingAfterPx },
                  }))
                }
              />

              <NumericItemsField
                label="四级字号"
                items={[
                  {
                    itemLabel: "H1",
                    detail: "一级标题",
                    value: draft.headings.h1SizePx,
                    min: Math.max(14, draft.headings.h2SizePx),
                    max: 48,
                    step: 1,
                    suffix: "px",
                    onChange: (h1SizePx) =>
                      setDraft((current) => ({
                        ...current,
                        headings: { ...current.headings, h1SizePx },
                      })),
                  },
                  {
                    itemLabel: "H2",
                    detail: "二级标题",
                    value: draft.headings.h2SizePx,
                    min: Math.max(14, draft.headings.h3SizePx),
                    max: Math.min(40, draft.headings.h1SizePx),
                    step: 1,
                    suffix: "px",
                    onChange: (h2SizePx) =>
                      setDraft((current) => ({
                        ...current,
                        headings: { ...current.headings, h2SizePx },
                      })),
                  },
                  {
                    itemLabel: "H3",
                    detail: "三级标题",
                    value: draft.headings.h3SizePx,
                    min: Math.max(12, draft.headings.h4SizePx),
                    max: Math.min(32, draft.headings.h2SizePx),
                    step: 1,
                    suffix: "px",
                    onChange: (h3SizePx) =>
                      setDraft((current) => ({
                        ...current,
                        headings: { ...current.headings, h3SizePx },
                      })),
                  },
                  {
                    itemLabel: "H4",
                    detail: "默认与正文同号、加粗",
                    value: draft.headings.h4SizePx,
                    min: 12,
                    max: Math.min(28, draft.headings.h3SizePx),
                    step: 1,
                    suffix: "px",
                    onChange: (h4SizePx) =>
                      setDraft((current) => ({
                        ...current,
                        headings: { ...current.headings, h4SizePx },
                      })),
                  },
                ]}
              />
            </div>
          </StyleSectionCard>

          <StyleSectionCard eyebrow="Lists" title="列表" description="项目符号、有序列表与 Todo">
            <div className="grid gap-2.5">
              <CompactFieldRow>
                <FontSelectionField
                  label="字体"
                  value={draft.list.fontFamily}
                  systemFontFamilies={systemFontFamilies}
                  systemFontsState={systemFontFamiliesQuery.status}
                  onChange={(fontFamily) =>
                    setDraft((current) => ({
                      ...current,
                      list: { ...current.list, fontFamily },
                    }))
                  }
                />
                <NumericField
                  label="字号"
                  value={draft.list.fontSizePx}
                  min={12}
                  max={28}
                  step={1}
                  suffix="px"
                  onChange={(fontSizePx) =>
                    setDraft((current) => ({
                      ...current,
                      list: { ...current.list, fontSizePx },
                    }))
                  }
                />
                <NumericField
                  label="行距"
                  value={draft.list.lineHeight}
                  min={1}
                  max={2.4}
                  step={0.05}
                  onChange={(lineHeight) =>
                    setDraft((current) => ({
                      ...current,
                      list: { ...current.list, lineHeight },
                    }))
                  }
                />
              </CompactFieldRow>

              <NumericPairField
                label="列表段落间距"
                firstLabel="段前"
                firstValue={draft.list.paragraphSpacingBeforePx}
                secondLabel="段后"
                secondValue={draft.list.paragraphSpacingAfterPx}
                min={0}
                max={48}
                step={1}
                suffix="px"
                onFirstChange={(paragraphSpacingBeforePx) =>
                  setDraft((current) => ({
                    ...current,
                    list: { ...current.list, paragraphSpacingBeforePx },
                  }))
                }
                onSecondChange={(paragraphSpacingAfterPx) =>
                  setDraft((current) => ({
                    ...current,
                    list: { ...current.list, paragraphSpacingAfterPx },
                  }))
                }
              />
            </div>
          </StyleSectionCard>
            </fieldset>
          </div>
        </div>
      </div>
    </section>
  );
}

function StyleSectionCard({
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="settings-section">
      <SectionHeader title={title} description={description} />
      <div className="mt-4 border-t border-border pt-4">{children}</div>
    </section>
  );
}

function CompactFieldRow({
  children,
  className = "md:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)_minmax(0,0.85fr)]",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={["grid gap-2.5", className].join(" ")}>{children}</div>;
}

function FontSelectionField({
  label,
  value,
  systemFontFamilies,
  systemFontsState,
  onChange,
}: {
  label: string;
  value: RichTextFontSelection;
  systemFontFamilies: string[];
  systemFontsState: "error" | "pending" | "success";
  onChange: (value: RichTextFontSelection) => void;
}) {
  const selectionValue = serializeFontSelection(value);
  const currentSystemFontMissing =
    value.source === "system" &&
    !systemFontFamilies.some(
      (fontFamily) => fontFamily.localeCompare(value.value, undefined, { sensitivity: "base" }) === 0,
    );

  return (
    <label className={settingsFieldClassName}>
      <span className={settingsFieldLabelClassName}>{label}</span>
      <select
        value={selectionValue}
        onChange={(event) => onChange(parseFontSelection(event.target.value))}
        className={settingsSelectClassName}
      >
        <optgroup label="预设字体">
          {RICH_TEXT_FONT_PRESET_OPTIONS.map((option) => (
            <option
              key={option.value}
              value={serializeFontSelection(createPresetFontSelection(option.value))}
            >
              {option.label}
            </option>
          ))}
        </optgroup>
        <optgroup label="系统字体">
          {currentSystemFontMissing ? (
            <option value={selectionValue}>{value.value}（当前设置）</option>
          ) : null}
          {systemFontFamilies.map((fontFamily) => (
            <option
              key={fontFamily}
              value={serializeFontSelection(createSystemFontSelection(fontFamily))}
            >
              {fontFamily}
            </option>
          ))}
        </optgroup>
      </select>
      {systemFontsState !== "success" || currentSystemFontMissing ? (
        <span className="text-ui text-text-soft">
          {systemFontsState === "pending"
            ? "正在读取本机字体..."
            : systemFontsState === "error"
              ? "读取系统字体失败，仍可继续使用预设字体。"
              : "当前工作区保存了这款字体，但本机暂未检测到。"}
        </span>
      ) : null}
    </label>
  );
}

function NumericField({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className={settingsFieldClassName}>
      <span className={settingsFieldLabelClassName}>{label}</span>
      <NumericInputControl
        value={value}
        min={min}
        max={max}
        step={step}
        suffix={suffix}
        onChange={onChange}
      />
    </label>
  );
}

function NumericPairField({
  label,
  firstLabel,
  firstValue,
  secondLabel,
  secondValue,
  min,
  max,
  step,
  suffix,
  onFirstChange,
  onSecondChange,
}: {
  label: string;
  firstLabel: string;
  firstValue: number;
  secondLabel: string;
  secondValue: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onFirstChange: (value: number) => void;
  onSecondChange: (value: number) => void;
}) {
  return (
    <div className={settingsFieldClassName}>
      <span className={settingsFieldLabelClassName}>{label}</span>
      <div className="grid gap-2 sm:grid-cols-2">
        <NumericSubField
          label={firstLabel}
          value={firstValue}
          min={min}
          max={max}
          step={step}
          suffix={suffix}
          onChange={onFirstChange}
        />
        <NumericSubField
          label={secondLabel}
          value={secondValue}
          min={min}
          max={max}
          step={step}
          suffix={suffix}
          onChange={onSecondChange}
        />
      </div>
    </div>
  );
}

function NumericItemsField({
  label,
  items,
}: {
  label: string;
  items: Array<{
    itemLabel: string;
    detail?: string;
    value: number;
    min: number;
    max: number;
    step: number;
    suffix?: string;
    onChange: (value: number) => void;
  }>;
}) {
  return (
    <div className={settingsFieldClassName}>
      <span className={settingsFieldLabelClassName}>{label}</span>
      <div className="grid gap-2 sm:grid-cols-2">
        {items.map((item) => (
          <NumericSubField
            key={item.itemLabel}
            label={item.itemLabel}
            detail={item.detail}
            value={item.value}
            min={item.min}
            max={item.max}
            step={item.step}
            suffix={item.suffix}
            onChange={item.onChange}
          />
        ))}
      </div>
    </div>
  );
}

function NumericSubField({
  label,
  detail,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string;
  detail?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="grid gap-1 rounded-[var(--radius-6)] bg-bg-subtle px-2.5 py-2">
      <span className="flex items-baseline justify-between gap-2 text-caption font-medium uppercase tracking-[0.12em] text-text-soft">
        <span>{label}</span>
        {detail ? (
          <span className="truncate text-ui font-normal normal-case tracking-normal text-text-soft">
            {detail}
          </span>
        ) : null}
      </span>
      <NumericInputControl
        value={value}
        min={min}
        max={max}
        step={step}
        suffix={suffix}
        onChange={onChange}
      />
    </label>
  );
}

function NumericInputControl({
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="relative">
      <TextField
        fieldSize="sm"
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => {
          const nextValue = event.target.valueAsNumber;
          if (Number.isFinite(nextValue)) {
            onChange(nextValue);
          }
        }}
        className={suffix ? "pr-10" : undefined}
      />
      {suffix ? (
        <span className="pointer-events-none absolute inset-y-0 right-3 inline-flex items-center text-ui text-text-soft">
          {suffix}
        </span>
      ) : null}
    </div>
  );
}

function styleSignature(settings: RichTextStyleSettings) {
  return JSON.stringify(settings);
}

function serializeFontSelection(selection: RichTextFontSelection) {
  return `${selection.source}:${selection.value}`;
}

function parseFontSelection(serializedSelection: string): RichTextFontSelection {
  const separatorIndex = serializedSelection.indexOf(":");
  if (separatorIndex <= 0) {
    return createPresetFontSelection("workspace_sans");
  }

  const source = serializedSelection.slice(0, separatorIndex);
  const value = serializedSelection.slice(separatorIndex + 1);

  if (source === "system") {
    return createSystemFontSelection(value);
  }

  if (isRichTextFontPreset(value)) {
    return createPresetFontSelection(value);
  }

  return createPresetFontSelection("workspace_sans");
}

function mergeSystemFontFamilies(
  systemFontFamilies: string[],
  selections: RichTextFontSelection[],
) {
  const merged = [...systemFontFamilies];

  for (const selection of selections) {
    if (
      selection.source === "system" &&
      selection.value.trim().length > 0 &&
      !merged.some((fontFamily) => fontFamily.localeCompare(selection.value, undefined, { sensitivity: "base" }) === 0)
    ) {
      merged.push(selection.value);
    }
  }

  const deduped = new Map<string, string>();
  for (const fontFamily of merged) {
    const trimmed = fontFamily.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const key = trimmed.toLocaleLowerCase();
    if (!deduped.has(key)) {
      deduped.set(key, trimmed);
    }
  }

  return [...deduped.values()].sort((left, right) =>
    left.localeCompare(right, undefined, { sensitivity: "base" }),
  );
}
