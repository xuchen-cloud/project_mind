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
  settingsSelectClassName,
} from "./shared";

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
    onSuccess: async (skill) => {
      setStatus({ tone: "success", label: "Saved", message: "快捷操作已保存" });
      setIsCreatingSkill(false);
      setSkillDraft(createEditorSkillDraft());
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
      const detail = getErrorMessage(error, "保存 快捷操作失败");
      setStatus({ tone: "error", label: "Error", message: "保存 快捷操作失败" });
      pushToast({ tone: "error", title: "保存 快捷操作失败", detail });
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

  const editorSkillsBusy =
    saveEditorSkillMutation.isPending ||
    deleteEditorSkillMutation.isPending ||
    reorderEditorSkillMutation.isPending;
  const canCreateSkill =
    editorSkills.length < EDITOR_SKILL_LIMIT;

  const beginCreateSkill = useCallback(() => {
    setIsCreatingSkill(true);
    setSkillDraft(createEditorSkillDraft());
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
            description="选中文字或右键点击图片时，可以直接调用这里的操作，例如润色、翻译或提取图片文字。"
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone={editorSkillsBusy ? "warning" : "neutral"}>
                  {editorSkillsBusy ? "保存中" : `${editorSkills.length}/${EDITOR_SKILL_LIMIT} 个操作`}
                </StatusBadge>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  leadingIcon={<Plus size={14} />}
                  disabled={!canCreateSkill && !isCreatingSkill}
                  onClick={() => {
                    if (isCreatingSkill) {
                      closeCreateSkill();
                      return;
                    }
                    beginCreateSkill();
                  }}
                >
                  {isCreatingSkill ? "取消" : "新增操作"}
                </Button>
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
                text="还没有 快捷操作。新增后，右键文本选区就能直接调用。"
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

  useEffect(() => {
    setDraft(createEditorSkillDraft(skill));
  }, [skill]);

  return (
    <article
      data-layout-motion-id={`editor-skill-${skill.id}`}
      className={[
        "rounded-[var(--radius-8)] border bg-bg transition-[border-color,background-color] duration-[var(--duration-standard)] ease-[var(--ease-soft)]",
        expanded
          ? "border-[color-mix(in_srgb,var(--color-accent)_22%,var(--color-border))] bg-[color-mix(in_srgb,var(--color-accent)_8%,var(--color-bg))]"
          : "border-border hover:border-border-strong",
      ].join(" ")}
    >
      <div
        className="flex w-full items-start justify-between gap-3 px-3 py-3 text-left"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-8)] border border-border bg-bg-muted text-ui">
              {skill.icon?.trim() || "✦"}
            </span>
            <p className="truncate text-body font-medium text-text">{skill.name}</p>
            <StatusBadge tone={skill.resultMode === "modify" ? "neutral" : "success"}>
              {skill.resultMode === "modify" ? "修改内容" : skill.resultMode === "answer" ? "生成回答" : "自动判断"}
            </StatusBadge>
            <StatusBadge tone={skill.enabled ? "success" : "warning"}>
              {skill.enabled ? "启用" : "停用"}
            </StatusBadge>
            <StatusBadge tone={skill.showInTextMenu ? "neutral" : "warning"}>
              {skill.showInTextMenu ? "文本菜单" : "已隐藏"}
            </StatusBadge>
            {skill.showInImageMenu ? <StatusBadge tone="neutral">图片菜单</StatusBadge> : null}
          </div>
          <p className="mt-1 line-clamp-2 text-ui text-text-soft">
            {skill.description?.trim() || skill.prompt}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-8)] text-text-soft hover:bg-bg-hover hover:text-text disabled:cursor-not-allowed disabled:text-text-disabled"
            aria-label="上移操作"
            disabled={busy || !canMoveUp}
            onClick={(event) => {
              event.stopPropagation();
              onMove("up");
            }}
          >
            <ArrowUp size={14} />
          </button>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-8)] text-text-soft hover:bg-bg-hover hover:text-text disabled:cursor-not-allowed disabled:text-text-disabled"
            aria-label="下移操作"
            disabled={busy || !canMoveDown}
            onClick={(event) => {
              event.stopPropagation();
              onMove("down");
            }}
          >
            <ArrowDown size={14} />
          </button>
          <button
            ref={disclosureTriggerRef}
            type="button"
            aria-expanded={expanded}
            className="rounded-[var(--radius-8)] px-2 py-1 text-ui font-medium text-text-muted hover:bg-bg-hover hover:text-text"
            onClick={() => {
              const list = disclosureTriggerRef.current?.closest("[data-disclosure-list]") ?? null;
              commitListLayoutChange(list, () => setExpanded((current) => !current));
            }}
          >
            {expanded ? "收起" : "展开"}
          </button>
        </div>
      </div>

      <DisclosurePresence
        open={expanded}
        triggerRef={disclosureTriggerRef}
        className="border-t border-border px-3 pb-3 pt-3"
      >
          <EditorSkillEditor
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
            onDelete={() => onDelete(skill.id)}
          />
      </DisclosurePresence>
    </article>
  );
}

function EditorSkillEditor({
  draft,
  setDraft,
  busy,
  profiles,
  onSave,
  onCancel,
  onDelete,
  autoFocusName = false,
}: {
  draft: EditorSkillDraft;
  setDraft: Dispatch<SetStateAction<EditorSkillDraft>>;
  busy: boolean;
  profiles: AiProviderProfileRecord[];
  onSave: () => void;
  onCancel?: () => void;
  onDelete?: () => void;
  autoFocusName?: boolean;
}) {
  return (
    <>
      <div className="grid gap-3">
        <div className="grid gap-3 md:grid-cols-[5rem_minmax(0,1fr)]">
          <label className={settingsFieldClassName}>
            <span className={settingsFieldLabelClassName}>图标</span>
            <TextField
              fieldSize="sm"
              value={draft.icon}
              disabled={busy}
              onChange={(event) =>
                setDraft((current) => ({ ...current, icon: event.target.value }))
              }
              placeholder="✦"
            />
          </label>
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
          <textarea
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

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select
          value={draft.resultMode}
          disabled={busy}
          className={settingsSelectClassName}
          aria-label="操作结果模式"
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              resultMode: event.target.value as AiEditorSkillResultMode,
            }))
          }
        >
          <option value="modify">修改原文</option>
          <option value="answer">生成回答</option>
          <option value="auto">自动决定</option>
        </select>
        <TogglePill
          label={draft.enabled ? "启用" : "停用"}
          ariaLabel="快捷操作启用开关"
          checked={draft.enabled}
          disabled={busy}
          onChange={(checked) =>
            setDraft((current) => ({ ...current, enabled: checked }))
          }
        />
        <TogglePill
          label={draft.showInImageMenu ? "显示在图片菜单" : "从图片菜单隐藏"}
          ariaLabel="快捷操作图片菜单显示开关"
          checked={draft.showInImageMenu}
          disabled={busy}
          onChange={(checked) =>
            setDraft((current) => ({ ...current, showInImageMenu: checked }))
          }
        />
        <label className={settingsFieldClassName}>
          <span className={settingsFieldLabelClassName}>Skill 模型</span>
          <select
            value={draft.profileId}
            disabled={busy}
            className={settingsSelectClassName}
            onChange={(event) =>
              setDraft((current) => ({ ...current, profileId: event.target.value }))
            }
          >
            <option value="">使用默认模型</option>
            {profiles
              .filter((profile) =>
                profile.enabled && profile.supportsText && (!draft.showInImageMenu || profile.supportsImage),
              )
              .map((profile) => (
                <option key={profile.id} value={String(profile.id)} disabled={profile.keyReadable === false}>{profile.name} / {profile.defaultModel}{profile.keyReadable === false ? " · 密钥需更新" : ""}</option>
              ))}
          </select>
        </label>
        <TogglePill
          label={draft.showInTextMenu ? "显示在文本菜单" : "从文本菜单隐藏"}
          ariaLabel="快捷操作文本菜单显示开关"
          checked={draft.showInTextMenu}
          disabled={busy}
          onChange={(checked) =>
            setDraft((current) => ({ ...current, showInTextMenu: checked }))
          }
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border pt-3">
        <Button type="button" variant="primary" size="sm" disabled={busy} onClick={onSave}>
          {busy ? "保存中..." : "保存"}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
            取消
          </Button>
        ) : null}
        {onDelete ? (
          <Button type="button" variant="danger" size="sm" disabled={busy} onClick={onDelete}>
            删除
          </Button>
        ) : null}
      </div>
    </>
  );
}

function TogglePill({
  label,
  ariaLabel,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  ariaLabel?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={checked}
      disabled={disabled}
      className={[
        "flex h-8 items-center rounded-[var(--radius-8)] border px-3 text-ui font-medium transition-[border-color,background-color,color] duration-[var(--duration-standard)] ease-[var(--ease-soft)] disabled:cursor-not-allowed disabled:opacity-60",
        checked
          ? "border-[color-mix(in_srgb,var(--color-accent)_22%,var(--color-border))] bg-[color-mix(in_srgb,var(--color-accent)_10%,var(--color-bg))] text-accent"
          : "border-border bg-bg text-text-muted hover:border-border-strong hover:text-text",
      ].join(" ")}
      onClick={() => onChange(!checked)}
    >
      {label}
    </button>
  );
}
