import { Textarea } from "../../ui/shadcn/textarea";
import { Button as ShadcnButton } from "../../ui/shadcn/button";
import { SettingsSelect } from "./SettingsSelect";
import { editorSkillIcon, editorSkillIconOptions, editorSkillIconValue } from "../../ui/components/editorSkillIcons";
import { isAiCapabilityConfigured } from "../../lib/ai";
import type { Dispatch, SetStateAction } from "react";
import type { AiProviderProfileRecord } from "../../lib/types";
import { ProviderModelsPanel } from "./ProviderModelsPanel";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, LoaderCircle, Plus } from "lucide-react";

import { getErrorMessage } from "../../lib/errors";
import type {
  AiEditorSkillRecord,
  AiEditorSkillResultMode,
  AiEditorSkillUpsertInput,
  AiSettingsSnapshot,
} from "../../lib/types";
import { projectMindApi } from "../../services/projectMindApi";
import { queryKeys } from "../../lib/queryKeys";
import { useFeedbackStore } from "../../state/feedback-store";
import { cancelListLayoutMotion, commitListLayoutChange } from "../../ui/listLayoutMotion";
import {
  Button,
  IconButton,
  DisclosurePresence,
  EmptyState,
  SectionHeader,
  StatusBadge,
  SurfaceCard,
  TextField,
} from "../../ui/components";
import {
  settingsFieldClassName,
  settingsFieldHintClassName,
  settingsFieldLabelClassName,
} from "./shared";

import { useSettingsDraft } from "./useSettingsDraft";

const EDITOR_SKILL_LIMIT = 24;

function DisclosureMotionList({ children }: { children: ReactNode }) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const motionContainer = containerRef.current;
    return () => cancelListLayoutMotion(motionContainer);
  }, []);

  return (
    <div
      ref={containerRef}
      className="grid gap-2.5"
      data-disclosure-list
      data-list-layout-motion
    >
      {children}
    </div>
  );
}

interface EditorSkillDraft {
  id?: string;
  name: string;
  icon: string;
  description: string;
  prompt: string;
  resultMode: AiEditorSkillResultMode;
  showInTextMenu: boolean;
  showInImageMenu: boolean;
  profileId: string;
  sortOrder?: number;
  enabled: boolean;
}

interface LegacyEditorRewriteAction {
  id: number;
  label: string;
  prompt: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface AiSettingsPanelProps {
  open: boolean;
  section: "models" | "rewrite";
}

export function AiSettingsPanel({
  open,
  section,
}: AiSettingsPanelProps) {
  const queryClient = useQueryClient();
  const { pushToast, setStatus } = useFeedbackStore();

  const aiSettingsQuery = useQuery({
    queryKey: queryKeys.aiSettings,
    queryFn: projectMindApi.aiSettingsGet,
    enabled: open,
  });

  const snapshot = aiSettingsQuery.data;
  const editorSkills =
    snapshot?.editorSkills ??
    ((snapshot as unknown as { editorRewriteActions?: LegacyEditorRewriteAction[] } | undefined)
      ?.editorRewriteActions ?? []).map(legacyRewriteActionToSkill);
  const [isCreatingSkill, setIsCreatingSkill] = useState(false);
  const [skillDraft, setSkillDraft] = useState<EditorSkillDraft>(
    createEditorSkillDraft(),
  );

  const saveEditorSkillMutation = useMutation({
    mutationFn: projectMindApi.aiEditorSkillUpsert,
    onSuccess: async (skill, input) => {
      setStatus({ tone: "success", label: "Saved", message: "快捷操作已保存" });
      if (!input.id) {
        setIsCreatingSkill(false);
        setSkillDraft(createEditorSkillDraft());
      }
      queryClient.setQueryData<AiSettingsSnapshot>(queryKeys.aiSettings, (current) =>
        current
          ? {
              ...current,
              editorSkills: upsertEditorSkillRecord(
                current.editorSkills ??
                  ((current as unknown as { editorRewriteActions?: AiEditorSkillRecord[] })
                    .editorRewriteActions ?? []),
                skill,
              ),
            }
          : current,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiSettings });
    },
    onError: (error) => {
      const detail = getErrorMessage(error, "保存快捷操作失败");
      setStatus({ tone: "error", label: "Error", message: "保存快捷操作失败" });
      pushToast({ tone: "error", title: "保存快捷操作失败", detail });
    },
  });
  const deleteEditorSkillMutation = useMutation({
    mutationFn: projectMindApi.aiEditorSkillDelete,
    onSuccess: async (skills) => {
      setStatus({ tone: "success", label: "Deleted", message: "快捷操作已删除" });
      queryClient.setQueryData<AiSettingsSnapshot>(queryKeys.aiSettings, (current) =>
        current
          ? {
              ...current,
              editorSkills: skills,
            }
          : current,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiSettings });
    },
    onError: (error) => {
      const detail = getErrorMessage(error, "删除 快捷操作失败");
      setStatus({ tone: "error", label: "Error", message: "删除 快捷操作失败" });
      pushToast({ tone: "error", title: "删除 快捷操作失败", detail });
    },
  });
  const reorderEditorSkillMutation = useMutation({
    mutationFn: projectMindApi.aiEditorSkillReorder,
    onSuccess: async (skills) => {
      setStatus({ tone: "success", label: "Saved", message: "操作顺序已保存" });
      queryClient.setQueryData<AiSettingsSnapshot>(queryKeys.aiSettings, (current) =>
        current
          ? {
              ...current,
              editorSkills: skills,
            }
          : current,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiSettings });
    },
    onError: (error) => {
      const detail = getErrorMessage(error, "调整 快捷操作顺序失败");
      pushToast({ tone: "error", title: "调整 快捷操作顺序失败", detail });
    },
  });

  const createDirty = isCreatingSkill && JSON.stringify(skillDraft) !== JSON.stringify(createEditorSkillDraft());
  useSettingsDraft(createDirty, saveEditorSkillMutation.isPending);

  const editorSkillsBusy =
    saveEditorSkillMutation.isPending ||
    deleteEditorSkillMutation.isPending ||
    reorderEditorSkillMutation.isPending;
  const canCreateSkill =
    editorSkills.length < EDITOR_SKILL_LIMIT;

  const beginCreateSkill = useCallback(() => {
    setIsCreatingSkill(true);
  }, []);
  const closeCreateSkill = useCallback(() => {
    setIsCreatingSkill(false);
    setSkillDraft(createEditorSkillDraft());
  }, []);

  if (aiSettingsQuery.isLoading) {
    return (
      <div className="flex min-h-[32rem] items-center justify-center gap-2 text-body text-text-soft">
        <LoaderCircle className="spin" size={16} />
        正在加载 AI 设置...
      </div>
    );
  }

  if (aiSettingsQuery.isError || !snapshot) {
    return (
      <div className="flex min-h-[32rem] items-center justify-center">
        <EmptyState
          title="AI 设置暂时不可用"
          text="读取本地接入配置失败。可以重试一次，或稍后再打开。"
          action={
            <Button type="button" variant="secondary" onClick={() => aiSettingsQuery.refetch()}>
              重新加载
            </Button>
          }
          className="w-full max-w-lg"
        />
      </div>
    );
  }

  if (section === "rewrite") {
    return (
      <div className="grid gap-3">
        <section>
          <SectionHeader
            title="编辑器快捷操作"
            description="在笔记中选中文字或右键点击图片，使用润色、翻译、提取文字等操作。"
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone={editorSkillsBusy ? "warning" : "neutral"}>
                  {editorSkillsBusy ? "保存中" : `${editorSkills.length}/${EDITOR_SKILL_LIMIT} 个操作`}
                </StatusBadge>
                {!isCreatingSkill && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    leadingIcon={<Plus size={14} />}
                    disabled={editorSkillsBusy || !canCreateSkill}
                    onClick={beginCreateSkill}
                  >
                    新增操作
                  </Button>
                )}
              </div>
            }
          />

          <div className="mt-3 grid gap-2.5">
            <p className="text-ui text-text-soft">
              {isAiCapabilityConfigured(snapshot, "default") ? "文本模型已设置" : "文本模型待设置"} · {isAiCapabilityConfigured(snapshot, "image_default") ? "图片模型已设置" : "图片模型待设置"}。修改文本时会先显示预览，确认后才会写入。
            </p>
            {!canCreateSkill && !isCreatingSkill ? (
              <SurfaceCard subtle className="px-3 py-2.5">
                <p className="text-body text-text-muted">
                  已达到 {EDITOR_SKILL_LIMIT} 个操作上限。删除一个操作后可以继续新增。
                </p>
              </SurfaceCard>
            ) : null}

            {isCreatingSkill ? (
              <EditorSkillEditor
                dirty={createDirty}
                draft={skillDraft}
                setDraft={setSkillDraft}
                busy={editorSkillsBusy}
                profiles={snapshot.profiles}
                autoFocusName
                onSave={() => saveEditorSkillMutation.mutate(toEditorSkillInput(skillDraft))}
                onCancel={closeCreateSkill}
              />
            ) : null}

            {editorSkills.length > 0 ? (
              <DisclosureMotionList>
                {editorSkills.map((skill, index) => (
                  <EditorSkillRow
                    key={skill.id}
                    skill={skill}
                    busy={editorSkillsBusy}
                    profiles={snapshot.profiles}
                    canMoveUp={index > 0}
                    canMoveDown={index < editorSkills.length - 1}
                    onSave={(input) => saveEditorSkillMutation.mutate(input)}
                    onDelete={(skillId) =>
                      deleteEditorSkillMutation.mutate({ skillId })
                    }
                    onMove={(direction) => {
                      const nextSkills = moveEditorSkill(editorSkills, index, direction);
                      reorderEditorSkillMutation.mutate({
                        skillIds: nextSkills.map((item) => item.id),
                      });
                    }}
                  />
                ))}
              </DisclosureMotionList>
            ) : !isCreatingSkill ? (
              <EmptyState
                compact
                className="min-h-36"
                text="还没有快捷操作。点击「新增操作」创建第一个操作。"
              />
            ) : null}
          </div>
        </section>
      </div>
    );
  }

  return <ProviderModelsPanel snapshot={snapshot} />;
}

function createEditorSkillDraft(
  skill?: AiEditorSkillRecord | null,
): EditorSkillDraft {
  return {
    id: skill?.id,
    name: skill?.name ?? "",
    icon: skill?.icon ?? "",
    description: skill?.description ?? "",
    prompt: skill?.prompt ?? "",
    resultMode: skill?.resultMode ?? "modify",
    showInTextMenu: skill?.showInTextMenu ?? true,
    showInImageMenu: skill?.showInImageMenu ?? false,
    profileId: skill?.profileId ? String(skill.profileId) : "",
    sortOrder: skill?.sortOrder,
    enabled: skill?.enabled ?? true,
  };
}

function legacyRewriteActionToSkill(
  action: LegacyEditorRewriteAction,
  index: number,
): AiEditorSkillRecord {
  return {
    id: `rewrite-action-${action.id}`,
    name: action.label,
    icon: null,
    description: null,
    prompt: action.prompt,
    resultMode: "modify",
    showInTextMenu: true,
    showInImageMenu: false,
    profileId: null,
    sortOrder: index + 1,
    enabled: action.enabled,
    createdAt: action.createdAt,
    updatedAt: action.updatedAt,
  };
}

function toEditorSkillInput(draft: EditorSkillDraft): AiEditorSkillUpsertInput {
  return {
    id: draft.id,
    name: draft.name,
    icon: draft.icon,
    description: draft.description,
    prompt: draft.prompt,
    resultMode: draft.resultMode,
    showInTextMenu: draft.showInTextMenu,
    showInImageMenu: draft.showInImageMenu,
    profileId: draft.profileId ? Number(draft.profileId) : null,
    sortOrder: draft.sortOrder,
    enabled: draft.enabled,
  };
}

function upsertEditorSkillRecord(
  skills: AiEditorSkillRecord[],
  nextSkill: AiEditorSkillRecord,
) {
  const index = skills.findIndex((skill) => skill.id === nextSkill.id);
  if (index < 0) {
    return [...skills, nextSkill].sort(sortEditorSkills);
  }

  return skills
    .map((skill, currentIndex) => (currentIndex === index ? nextSkill : skill))
    .sort(sortEditorSkills);
}

function sortEditorSkills(left: AiEditorSkillRecord, right: AiEditorSkillRecord) {
  return left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, "zh-Hans-CN");
}

function moveEditorSkill(
  skills: AiEditorSkillRecord[],
  index: number,
  direction: "up" | "down",
) {
  const next = [...skills];
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= next.length) {
    return next;
  }
  [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
  return next;
}

function EditorSkillRow({
  skill,
  busy,
  profiles,
  canMoveUp,
  canMoveDown,
  onSave,
  onDelete,
  onMove,
}: {
  skill: AiEditorSkillRecord;
  busy: boolean;
  profiles: AiProviderProfileRecord[];
  canMoveUp: boolean;
  canMoveDown: boolean;
  onSave: (input: AiEditorSkillUpsertInput) => void;
  onDelete: (skillId: string) => void;
  onMove: (direction: "up" | "down") => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const disclosureTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [draft, setDraft] = useState<EditorSkillDraft>(() =>
    createEditorSkillDraft(skill),
  );

  const baseline = createEditorSkillDraft(skill);
  const comparable = (value: EditorSkillDraft) => JSON.stringify({ ...value, sortOrder: 0 });
  const baselineKey = comparable(baseline);
  const previousBaseline = useRef(baselineKey);
  useEffect(() => {
    if (previousBaseline.current !== baselineKey) {
      setDraft(createEditorSkillDraft(skill));
      previousBaseline.current = baselineKey;
    }
  }, [baselineKey, skill]);
  const dirty = comparable(draft) !== baselineKey;
  useSettingsDraft(dirty, busy);

  return (
    <article
      data-layout-motion-id={`editor-skill-${skill.id}`}
      className="border-b border-border"
    >
      <div className="flex w-full flex-wrap items-start justify-between gap-3 py-3 text-left">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <SkillIcon value={skill.icon} resultMode={skill.resultMode} />
            <h3 className="break-words">{skill.name}</h3>
            {!skill.enabled && <StatusBadge tone="warning">停用</StatusBadge>}
            <span className="text-ui text-text-muted">
              {skill.showInTextMenu && skill.showInImageMenu ? "文字和图片" : skill.showInTextMenu ? "文字" : skill.showInImageMenu ? "图片" : "已隐藏"}
              {" · "}{skill.resultMode === "modify" ? "修改内容" : skill.resultMode === "answer" ? "生成回答" : "自动判断"}
            </span>
          </div>
          <p className="mt-1 line-clamp-2 text-ui text-text-soft">
            {skill.description?.trim() || skill.prompt}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            type="button"
            aria-label="上移操作"
            disabled={busy || dirty || !canMoveUp}
            onClick={(event) => {
              event.stopPropagation();
              onMove("up");
            }}
          >
            <ArrowUp size={14} />
          </IconButton>
          <IconButton
            type="button"
            aria-label="下移操作"
            disabled={busy || dirty || !canMoveDown}
            onClick={(event) => {
              event.stopPropagation();
              onMove("down");
            }}
          >
            <ArrowDown size={14} />
          </IconButton>
          <ShadcnButton variant="layout" size="layout"
            ref={disclosureTriggerRef}
            type="button"
            aria-expanded={expanded}
            disabled={dirty}
            className="h-7 rounded-[var(--radius-6)] px-2 text-ui font-medium text-text-muted hover:bg-bg-hover hover:text-text disabled:opacity-60"
            onClick={() => {
              const list = disclosureTriggerRef.current?.closest("[data-disclosure-list]") ?? null;
              commitListLayoutChange(list, () => setExpanded((current) => !current));
            }}
          >
            {expanded ? "收起" : "展开"}
          </ShadcnButton>
        </div>
      </div>

      <DisclosurePresence
        open={expanded}
        triggerRef={disclosureTriggerRef}
        className="border-t border-border px-3 pb-3 pt-3"
      >
          <EditorSkillEditor
            dirty={dirty}
            draft={draft}
            setDraft={setDraft}
            busy={busy}
            profiles={profiles}
            onSave={() =>
              onSave({
                ...toEditorSkillInput(draft),
                id: skill.id,
                sortOrder: skill.sortOrder,
              })
            }
            onCancel={dirty ? () => setDraft(createEditorSkillDraft(skill)) : undefined}
            onDelete={() => onDelete(skill.id)}
          />
      </DisclosurePresence>
    </article>
  );
}

function EditorSkillEditor({
  dirty,
  draft,
  setDraft,
  busy,
  profiles,
  onSave,
  onCancel,
  onDelete,
  autoFocusName = false,
}: {
  dirty: boolean;
  draft: EditorSkillDraft;
  setDraft: Dispatch<SetStateAction<EditorSkillDraft>>;
  busy: boolean;
  profiles: AiProviderProfileRecord[];
  onSave: () => void;
  onCancel?: () => void;
  onDelete?: () => void;
  autoFocusName?: boolean;
}) {
  const compatibleModels = profiles.filter(profile =>
    profile.enabled && profile.supportsText && (!draft.showInImageMenu || profile.supportsImage)
  );
  const missingModel = !!draft.profileId && !compatibleModels.some(profile => String(profile.id) === draft.profileId);
  return (
    <>
      <div className="grid gap-3">
        <div className="grid gap-3 md:grid-cols-[minmax(10rem,auto)_minmax(0,1fr)]">
          <fieldset className={settingsFieldClassName}>
            <legend className={settingsFieldLabelClassName}>图标</legend>
            <div className="settings-icon-options flex flex-wrap gap-1" role="group" aria-label="操作图标">
              {editorSkillIconOptions.map(option => <IconButton key={option.value} size="sm" title={option.label} aria-label={option.label}
                aria-pressed={editorSkillIconValue(draft.icon) === option.value} disabled={busy}
                variant={editorSkillIconValue(draft.icon) === option.value ? "secondary" : "ghost"}
                onClick={() => setDraft(current => ({ ...current, icon: option.value }))}><option.icon size={14} /></IconButton>)}
            </div>
          </fieldset>
          <label className={settingsFieldClassName}>
            <span className={settingsFieldLabelClassName}>操作名称</span>
            <TextField
              fieldSize="sm"
              autoFocus={autoFocusName}
              value={draft.name}
              disabled={busy}
              onChange={(event) =>
                setDraft((current) => ({ ...current, name: event.target.value }))
              }
              placeholder="比如：翻译成英文"
            />
          </label>
        </div>

        <label className={settingsFieldClassName}>
          <span className={settingsFieldLabelClassName}>操作描述</span>
          <TextField
            fieldSize="sm"
            value={draft.description}
            disabled={busy}
            onChange={(event) =>
              setDraft((current) => ({ ...current, description: event.target.value }))
            }
            placeholder="可选，用来说明这项操作会做什么"
          />
        </label>

        <label className={settingsFieldClassName}>
          <span className={settingsFieldLabelClassName}>提示词</span>
          <Textarea data-appearance="layout"
            value={draft.prompt}
            disabled={busy}
            onChange={(event) =>
              setDraft((current) => ({ ...current, prompt: event.target.value }))
            }
            rows={5}
            className="min-h-28 rounded-[var(--radius-8)] border border-border bg-bg px-3 py-2.5 text-body text-text outline-none transition-[border-color] duration-[var(--duration-standard)] ease-[var(--ease-soft)] hover:border-border-strong focus:border-accent disabled:bg-bg-subtle disabled:text-text-soft"
            placeholder="比如：请保持原意，把这段文字翻译成自然、专业的英文。"
          />
          <span className={settingsFieldHintClassName}>
            写明你希望 AI 如何处理选中的内容。执行时会自动附上文本、图片和标注。
          </span>
        </label>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className={settingsFieldClassName}>
          <span className={settingsFieldLabelClassName}>操作结果</span>
          <SettingsSelect
            label="操作结果模式"
            value={draft.resultMode}
            disabled={busy}
            options={[
              { value: "modify", label: "修改原文" },
              { value: "answer", label: "生成回答" },
              { value: "auto", label: "自动决定" },
            ]}
            onChange={value => setDraft(current => ({ ...current, resultMode: value as AiEditorSkillResultMode }))}
          />
        </label>
        <label className={settingsFieldClassName}>
          <span className={settingsFieldLabelClassName}>操作模型</span>
          <SettingsSelect
            label="操作模型"
            value={draft.profileId}
            disabled={busy}
            onChange={value => setDraft(current => ({ ...current, profileId: value }))}
            options={[
              { value: "", label: "使用默认模型" },
              ...(missingModel ? [{ value: draft.profileId, label: "原模型不可用，请重新选择", disabled: true }] : []),
              ...compatibleModels.map(profile => ({
                value: String(profile.id),
                group: profile.name,
                disabled: profile.keyReadable === false,
                label: profile.defaultModel + (profile.keyReadable === false ? " · 密钥需更新" : ""),
              })),
            ]}
          />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-ui">
        {([
          ["enabled", "启用操作"],
          ["showInTextMenu", "显示在文字菜单"],
          ["showInImageMenu", "显示在图片菜单"],
        ] as const).map(([key, label]) => (
          <label key={key} className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={draft[key]}
              disabled={busy}
              onChange={event => {
                const checked = event.target.checked;
                setDraft(current => ({ ...current, [key]: checked }));
              }}
            />
            {label}
          </label>
        ))}
      </div>

      {dirty ? <p role="status" className="mt-3 text-ui text-text-muted">有未保存的更改</p> : null}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
        {onDelete && <Button type="button" variant="danger" className="mr-auto" size="sm" disabled={busy} onClick={onDelete}>删除</Button>}
        {onCancel && <Button type="button" size="sm" disabled={busy} onClick={onCancel}>取消</Button>}
        <Button type="button" variant="primary" size="sm" disabled={busy || !dirty || missingModel || !draft.name.trim() || !draft.prompt.trim()} onClick={onSave}>
          {busy ? "保存中…" : "保存"}
        </Button>
      </div>
    </>
  );
}

function SkillIcon({ value, resultMode }: { value: string | null | undefined; resultMode: string }) {
  const Icon = editorSkillIcon(value, resultMode);
  return <Icon size={14} aria-hidden="true" className="shrink-0 text-text-muted" />;
}
