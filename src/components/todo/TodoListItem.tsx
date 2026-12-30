import { Button as ShadcnButton } from "../../ui/shadcn/button";
import { Checkbox } from "../../ui/shadcn/checkbox";
import { useModernLayout } from "../../state/layout-mode";
import { withWorkspaceBinding } from "../../lib/workspace-operation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ChevronDown, ChevronUp, Check, Flag, Pencil, Trash2 } from "lucide-react";

import { useDismissOnOutside } from "../../hooks/useDismissOnOutside";
import { useMotionPresence } from "../../hooks/useMotionPresence";
import { shouldIgnoreContextMenuTarget } from "../../lib/context-menu";
import { queryKeys } from "../../lib/queryKeys";
import { projectMindApi } from "../../services/projectMindApi";
import {
  type InternalReferenceTarget,
} from "../../lib/internalReferences";
import type { ContactMentionTarget } from "../../lib/contactMentions";
import type {
  DocumentTagRecord,
  InternalReferenceContext,
  ProjectTagRecord,
  TodoPriority,
  TodoProgressRecord,
  TodoRecord,
  TodoTagUpdateHandler,
} from "../../lib/types";
import { ActionContextMenu, Button, IconButton, Tooltip, ListPinIndicator, type ContextMenuAction } from "../../ui/components";
import { cn } from "../../ui/lib/cn";
import { commitListLayoutChange } from "../../ui/listLayoutMotion";
import {
  InternalReferenceInlineText,
} from "../internal-reference";
import { TodoInlineContentEditor, type TodoInlineContentEditorHandle } from "./TodoInlineContentEditor";
import { TodoInlineProgressEditor } from "./TodoInlineProgressEditor";
import { TodoProgressTextEditor } from "./TodoProgressTextEditor";
import { EntityTagEditor } from "../tags/EntityTagEditor";
import { parseProgressInput, priorityColorValue, sortTodoProgresses, TODO_PRIORITY_OPTIONS } from "./todo-utils";
import { TODO_COMPLETION_HOLD_MS, TODO_COMPLETION_EXIT_MS, waitForTodoCompletion } from "./todo-motion";
import { TodoPrioritySelector } from "./TodoPrioritySelector";
import { TodoDueDate } from "./TodoDueDate";

const SUBITEM_CONTROLS_HOT_ZONE_PX = 14;
const SUBITEM_CONTROLS_REVEAL_DELAY_MS = 400;

type ProgressVisualState = "completing" | "restoring" | null;

export function TodoListItem({
  todo,
  pinned = false,
  compact = false,
  allowInlineEdit = false,
  allowInlineProgress = false,
  expanded = false,
  statusTransition = null,
  onToggleStatus,
  onUpdatePriority,
  onUpdateContent,
  onUpdateTags,
  onAddProgress,
  onUpdateProgress,
  onDeleteProgress,
  onToggleExpanded,
  onOpenContextMenu,
  onError,
  onOpenInternalReference,
  onOpenContactMention,
  availableTags = [],
  availableTagScopeProjectId = null,
  allowTagCreation = true,
}: {
  todo: TodoRecord;
  pinned?: boolean;
  isFirst?: boolean;
  compact?: boolean;
  allowInlineEdit?: boolean;
  allowInlineProgress?: boolean;
  expanded?: boolean;
  statusTransition?: "completing" | "restoring" | null;
  onToggleStatus: (todoId: number, status: TodoRecord["status"]) => Promise<unknown> | void;
  onUpdatePriority: (todoId: number, priority: TodoPriority) => Promise<unknown> | void;
  onUpdateContent: (todoId: number, content: string, dueDate?: string | null) => Promise<unknown> | void;
  onUpdateTags?: TodoTagUpdateHandler;
  onAddProgress: (
    todoId: number,
    payload: { content: string; progressDate: string; dueDate?: string | null },
  ) => Promise<unknown> | void;
  onUpdateProgress: (
    progressId: number,
    payload: { content: string; progressDate: string; dueDate?: string | null; status?: TodoRecord["status"] },
  ) => Promise<unknown> | void;
  onDeleteProgress: (progressId: number) => Promise<unknown> | void;
  onToggleExpanded: (todoId: number, nextExpanded?: boolean) => void;
  onOpenContextMenu: (todoId: number, x: number, y: number) => void;
  onError?: (message: string) => void;
  onOpenInternalReference?: (reference: InternalReferenceTarget) => Promise<boolean> | boolean;
  onOpenContactMention?: (mention: ContactMentionTarget) => Promise<boolean> | boolean;
  availableTags?: ProjectTagRecord[];
  availableTagScopeProjectId?: number | null;
  allowTagCreation?: boolean;
}) {
  const queryClient = useQueryClient();
  const [contentEditing, setContentEditing] = useState(false);
  const [cardEditing, setCardEditing] = useState(false);
  const contentEditorRef = useRef<TodoInlineContentEditorHandle | null>(null);
  const cardEditRef = useDismissOnOutside<HTMLElement>({ enabled: cardEditing, onDismiss: () => setCardEditing(false), listenFocusIn: false });
  const [tagEditing, setTagEditing] = useState(false);
  const completionRequests = useRef(new Map<number, symbol>());
  const [inlineProgressEditing, setInlineProgressEditing] = useState(false);
  const [addProgressRequest, setAddProgressRequest] = useState(0);
  const [historyEditingProgressIds, setHistoryEditingProgressIds] = useState<Set<number>>(
    () => new Set(),
  );
  const progressEditing = inlineProgressEditing || historyEditingProgressIds.size > 0;
  const [subitemControlsVisible, setSubitemControlsVisible] = useState(false);
  const [progressTransitions, setProgressTransitions] = useState<
    Record<number, { progress: TodoProgressRecord; phase: ProgressVisualState }>
  >({});
  const expandButtonRef = useRef<HTMLButtonElement | null>(null);
  const subitemControlsTimerRef = useRef<number | null>(null);
  const createdTagsRef = useRef<ProjectTagRecord[]>([]);
  const needsProjectTagOptions =
    todo.scope === "project" &&
    todo.projectId != null &&
    availableTagScopeProjectId !== todo.projectId;
  const projectTagSettingsQuery = useQuery({
    queryKey: queryKeys.projectTags.project(todo.projectId),
    queryFn: () => withWorkspaceBinding(queryClient, binding => projectMindApi.projectTagSettingsGet({ projectId: todo.projectId! }, binding)),
    enabled: needsProjectTagOptions,
  });
  const scopedAvailableTags = needsProjectTagOptions
    ? (projectTagSettingsQuery.data?.tags ?? [])
    : availableTags;
  const todoState = [
    todo.status === "finished" ? "finished" : "unfinished",
    expanded ? "expanded" : "",
    contentEditing ? "editing" : "",
    progressEditing ? "progress-editing" : "",
    statusTransition ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  const mergedProgresses = sortTodoProgresses([
    ...todo.progresses.map((progress) => progressTransitions[progress.id]?.progress ?? progress),
    ...Object.entries(progressTransitions)
      .filter(([progressId]) => !todo.progresses.some((progress) => progress.id === Number(progressId)))
      .map(([, transition]) => transition.progress),
  ]);
  const internalReferenceContext: InternalReferenceContext =
    todo.scope === "project" && todo.projectId != null
      ? { scope: "project", projectId: todo.projectId }
      : { scope: "workspace", projectId: null };
  const sortedProgresses = mergedProgresses;
  const visibleUnfinishedSubItems = sortedProgresses.filter((progress) => {
    const phase = progressTransitions[progress.id]?.phase;
    return progress.status !== "finished" || phase === "completing";
  });
  const finishedSubItems = sortedProgresses.filter(
    (progress) =>
      progress.status === "finished" && progressTransitions[progress.id]?.phase !== "completing",
  );
  const modern = useModernLayout();
  const canExpand = finishedSubItems.length > 0 || (modern && (allowInlineProgress || visibleUnfinishedSubItems.length > 0));
  const canShowSubitemControls = allowInlineProgress || canExpand;
  const shouldShowSubitemControls =
    canShowSubitemControls &&
    (cardEditing || subitemControlsVisible || expanded || contentEditing || tagEditing || progressEditing);
  function resolveListContainer() {
    return document.getElementById(`todo-${todo.id}`)?.closest("[data-list-layout-motion]") ?? null;
  }
  function commitExpanded(nextExpanded?: boolean) {
    commitListLayoutChange(resolveListContainer(), () => onToggleExpanded(todo.id, nextExpanded));
  }
  const finishedPanelPresence = useMotionPresence(expanded && canExpand, {
    commitExit: (update) => {
      commitListLayoutChange(resolveListContainer(), update);
    },
  });
  const expandedItemRef = useDismissOnOutside<HTMLElement>({
    enabled: expanded,
    onDismiss: () => commitExpanded(false),
    ignoredRefs: [expandButtonRef],
    listenFocusIn: false,
  });

  useEffect(() => () => clearSubitemControlsTimer(), []);

  useEffect(() => {
    if (!expanded || canExpand) {
      return;
    }

    commitExpanded(false);
  }, [canExpand, expanded, onToggleExpanded, todo.id]);

  useEffect(() => {
    setProgressTransitions((current) => {
      const next = { ...current };
      let changed = false;

      for (const [progressId, transition] of Object.entries(current)) {
        const source = todo.progresses.find((progress) => progress.id === Number(progressId));
        if (!source || source.status === transition.progress.status) {
          delete next[Number(progressId)];
          changed = true;
        }
      }

      return changed ? next : current;
    });
  }, [todo.progresses]);

  function clearSubitemControlsTimer() {
    if (subitemControlsTimerRef.current === null) {
      return;
    }

    window.clearTimeout(subitemControlsTimerRef.current);
    subitemControlsTimerRef.current = null;
  }

  function handleToggle() {
    return onToggleStatus(todo.id, todo.status === "finished" ? "unfinished" : "finished");
  }

  async function handleProgressStatusToggle(
    progressId: number,
    progress: TodoProgressRecord,
    nextStatus: TodoRecord["status"],
  ) {
    const request = Symbol();
    completionRequests.current.set(progressId, request);
    const currentProgress =
      mergedProgresses.find((candidate) => candidate.id === progressId) ?? progress;
    const phase = nextStatus === "finished" ? "completing" : "restoring";
    const nextProgress = {
      ...currentProgress,
      status: nextStatus,
      completedAt:
        nextStatus === "finished"
          ? currentProgress.completedAt ?? new Date().toISOString()
          : null,
    };

    setProgressTransitions((current) => ({
      ...current,
      [progressId]: { progress: nextProgress, phase },
    }));

    try {
      if (nextStatus === "finished") {
        await waitForTodoCompletion();
      }
      if (completionRequests.current.get(progressId) !== request) return;
      await onUpdateProgress(progressId, {
        content: currentProgress.content,
        progressDate: currentProgress.progressDate,
        ...(currentProgress.dueDate ? { dueDate: currentProgress.dueDate } : {}),
        status: nextStatus,
      });
    } catch (error) {
      setProgressTransitions((current) => {
        if (current[progressId]?.progress.status !== nextStatus) {
          return current;
        }
        const next = { ...current };
        delete next[progressId];
        return next;
      });
      throw error;
    }
  }

  const handleHistoryProgressEditingChange = useCallback(
    (progressId: number, editing: boolean) => {
      setHistoryEditingProgressIds((current) => {
        const next = new Set(current);
        if (editing) {
          next.add(progressId);
        } else {
          next.delete(progressId);
        }
        return next;
      });
    },
    [],
  );

  function renderProgressItem(progress: TodoProgressRecord, bordered: boolean) {
    return (
      <TodoHistoryProgressItem
        key={progress.id}
        progress={progress}
        internalReferenceContext={internalReferenceContext}
        editable={allowInlineProgress}
        bordered={bordered}
        showCheckbox
        visualState={progressTransitions[progress.id]?.phase ?? null}
        onUpdateProgress={onUpdateProgress}
        onDeleteProgress={onDeleteProgress}
        onToggleStatus={(progressId, nextStatus) =>
          handleProgressStatusToggle(progressId, progress, nextStatus)
        }
        onError={onError}
        onOpenInternalReference={onOpenInternalReference}
        onOpenContactMention={onOpenContactMention}
        onEditingChange={handleHistoryProgressEditingChange}
        onContinueAdding={() => setAddProgressRequest((request) => request + 1)}
      />
    );
  }

  function handleCardPointerMove(event: ReactPointerEvent<HTMLElement>) {
    if (!canShowSubitemControls || shouldShowSubitemControls) {
      clearSubitemControlsTimer();
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const inHotZone = event.clientY >= rect.bottom - SUBITEM_CONTROLS_HOT_ZONE_PX;
    if (!inHotZone) {
      clearSubitemControlsTimer();
      return;
    }

    if (subitemControlsTimerRef.current === null) {
      subitemControlsTimerRef.current = window.setTimeout(() => {
        subitemControlsTimerRef.current = null;
        setSubitemControlsVisible(true);
      }, SUBITEM_CONTROLS_REVEAL_DELAY_MS);
    }
  }

  function handleCardPointerLeave() {
    clearSubitemControlsTimer();
    setSubitemControlsVisible(false);
  }

  function handleSubitemControlsPointerLeave() {
    if (progressEditing || expanded) {
      return;
    }

    setSubitemControlsVisible(false);
  }

  const priorityLabel = TODO_PRIORITY_OPTIONS.find((option) => option.value === todo.priority)?.optionLabel;
  const subtasksEmpty = visibleUnfinishedSubItems.length === 0 &&
    !(finishedPanelPresence.mounted && canExpand) && !cardEditing && !inlineProgressEditing;

  const subitemControls = allowInlineProgress || canExpand ? (
    <div
      className={cn(
        "todo-card__subitem-row",
        shouldShowSubitemControls && "todo-card__subitem-row--visible",
      )}
      data-visibility="hover"
      onPointerLeave={handleSubitemControlsPointerLeave}
    >
      <div className={cn("todo-card__add-subtask", cardEditing && "todo-rail__composer-add-subtask")}>
        <TodoInlineProgressEditor
          startAddingRequest={addProgressRequest}
          continueOnEnter
          latestProgress={null}
          editable={allowInlineProgress}
          onError={onError}
          internalReferenceContext={internalReferenceContext}
          onOpenInternalReference={onOpenInternalReference}
          onOpenContactMention={onOpenContactMention}
          onEditingChange={setInlineProgressEditing}
          onSave={(payload) => onAddProgress(todo.id, payload)}
          onUpdateLatestProgress={onUpdateProgress}
          onDeleteLatestProgress={onDeleteProgress}
        />
      </div>
      {canExpand && !modern ? (
        <IconButton
          ref={expandButtonRef}
          type="button"
          size="sm"
          variant="ghost"
          className={cn(
            "todo-card__expand",
            progressEditing && "todo-card__expand--hidden",
          )}
          disabled={progressEditing}
          tabIndex={progressEditing ? -1 : undefined}
          aria-hidden={progressEditing || undefined}
          aria-label={expanded ? "收起已完成子项" : "展开已完成子项"}
          onClick={() => commitExpanded()}
        >
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </IconButton>
      ) : null}
    </div>
  ) : null;

  return (
    <article
      id={`todo-${todo.id}`}
      data-todo-id={todo.id}
      data-layout-motion-id={`todo-${todo.id}`}
      ref={(node) => { expandedItemRef.current = node; cardEditRef.current = node; }}
      className={cn("todo-card group", cardEditing && "todo-card--editing todo-rail__composer")}
      data-state={todoState}
      style={
        {
          "--todo-priority-color": priorityColorValue(todo.priority),
          "--todo-completion-hold": `${TODO_COMPLETION_HOLD_MS}ms`,
          "--todo-completion-exit": `${TODO_COMPLETION_EXIT_MS}ms`,
        } as CSSProperties
      }
      onContextMenu={(event) => {
        if (ignoreTodoMenuTarget(event.target)) {
          return;
        }
        event.preventDefault();
        onOpenContextMenu(todo.id, event.clientX, event.clientY);
      }}
      onKeyDown={event => {
        if (!isContextMenuKey(event) || ignoreTodoMenuTarget(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        const target = event.target instanceof HTMLElement ? event.target : event.currentTarget;
        const rect = target.getBoundingClientRect();
        onOpenContextMenu(todo.id, rect.left, rect.bottom);
      }}
      onPointerMove={handleCardPointerMove}
      onPointerLeave={handleCardPointerLeave}
    >
      <div className={cn("todo-card__row", compact && "todo-card__row--compact")}>
        <div className="todo-card__main">
          <div className="todo-card__primary" data-pinned={pinned || undefined}>
            <div className="todo-card__headline">
              <div className="todo-card__content">
                <TodoInlineContentEditor
                  ref={contentEditorRef}
                  value={todo.content}
                  progress={modern ? { finished: finishedSubItems.length, total: sortedProgresses.length, expanded, onToggle: () => commitExpanded() } : undefined}
                  dueDate={todo.dueDate}
                  metadataAction={modern && !cardEditing && expanded ? <Tooltip label={priorityLabel}>
                    <ShadcnButton variant="layout" size="layout" type="button" className="todo-task-priority"
                      aria-label={`编辑优先级，${priorityLabel}`} title={priorityLabel}
                      style={{ color: priorityColorValue(todo.priority) }}
                      onClick={event => { event.stopPropagation(); setCardEditing(true); }}>
                      <Flag size={14} aria-hidden="true" />
                    </ShadcnButton>
                  </Tooltip> : undefined}
                  editable={allowInlineEdit}
                  onError={onError}
                  internalReferenceContext={internalReferenceContext}
                  onOpenInternalReference={onOpenInternalReference}
                  onOpenContactMention={onOpenContactMention}
                  onEditingChange={(editing) => { setContentEditing(editing); if (editing) setCardEditing(true); }}
                  onSave={(content, dueDate) => onUpdateContent(todo.id, content, dueDate)}
                />
              </div>
              {modern ? <Checkbox
                className="todo-card__checkbox"
                aria-label={todo.status === "finished" ? "标记为未完成" : "标记为已完成"}
                checked={todo.status === "finished"}
                disabled={contentEditing}
                onCheckedChange={() => { void handleToggle(); }}
              /> : <ShadcnButton variant="layout" size="layout"
                type="button"
                className="todo-card__check"
                aria-label={todo.status === "finished" ? "标记为未完成" : "标记为已完成"}
                aria-pressed={todo.status === "finished"}
                disabled={contentEditing}
                onClick={() => {
                  void handleToggle();
                }}
              >
                <span className="todo-card__check-ring">
                  <span className="todo-card__check-glyph" aria-hidden="true">
                    {todo.status === "finished" ? <Check size={11} /> : null}
                  </span>
                </span>
              </ShadcnButton>}
            </div>
            {modern && !cardEditing && canExpand && <IconButton ref={expandButtonRef} type="button" size="sm"
              className="todo-task-expand" aria-label={expanded ? "收起子任务" : "展开子任务"} aria-expanded={expanded}
              disabled={progressEditing} onClick={() => commitExpanded()}>
              {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </IconButton>}
            {pinned ? <ListPinIndicator className="todo-card__pin" /> : null}
            {!cardEditing ? <span className="todo-card__priority-mark" role="img" aria-label={priorityLabel} title={priorityLabel} /> : null}
          </div>

          <div className="todo-card__subtasks" data-empty={subtasksEmpty || undefined}>
            {visibleUnfinishedSubItems.length > 0 && (!modern || expanded || cardEditing || progressEditing) ? (
              <div className="todo-card__progress-stack">
                {visibleUnfinishedSubItems.map((progress) => renderProgressItem(progress, false))}
              </div>
            ) : null}

            {cardEditing ? subitemControls : null}

            {finishedPanelPresence.mounted && canExpand ? (
              <div
                className="todo-card__finished-panel"
                data-presence={finishedPanelPresence.state}
                aria-hidden={finishedPanelPresence.state === "closing" || undefined}
                inert={finishedPanelPresence.state === "closing" ? true : undefined}
                onTransitionEnd={finishedPanelPresence.onTransitionEnd}
              >
                <div className="grid">
                  {finishedSubItems.map((progress, index) =>
                    renderProgressItem(progress, index > 0),
                  )}
                </div>
              </div>
            ) : null}
          </div>
          {cardEditing ? (
            <TodoPrioritySelector value={todo.priority} onChange={(priority) => {
              Promise.resolve(onUpdatePriority(todo.id, priority)).catch((error) => onError?.(String(error)));
            }} />
          ) : null}
            {(todo.tags ?? []).length > 0 ||
            (allowTagCreation &&
              (cardEditing || contentEditing || tagEditing) &&
              onUpdateTags) ? (
              <div
                className={cn("todo-card__tag-row", cardEditing && "todo-rail__composer-tags")}
                onMouseDownCapture={() => setTagEditing(true)}
                onFocusCapture={() => setTagEditing(true)}
                onBlurCapture={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    setTagEditing(false);
                  }
                }}
              >
                <EntityTagEditor

                  projectId={todo.projectId}
                  availableTags={scopedAvailableTags}
                  tags={todo.tags ?? []}
                  compact
                  inputPlaceholder={cardEditing ? "新增标签" : "# 新增标签"}
                  revealInput={cardEditing}

                  mode={
                    (cardEditing || contentEditing || tagEditing) && onUpdateTags
                      ? allowTagCreation
                        ? "full"
                        : "edit"
                      : "display"
                  }
                  onCreated={(tag) => {
                    createdTagsRef.current = [
                      ...createdTagsRef.current.filter((item) => item.id !== tag.id),
                      tag,
                    ];
                  }}
                  onChange={(tagIds) => {
                    const tagRecords = [
                      ...(todo.tags ?? []),
                      ...scopedAvailableTags,
                      ...createdTagsRef.current,
                    ];
                    const optimisticTags = tagIds
                      .map((tagId) => tagRecords.find((tag) => tag.id === tagId))
                      .filter((tag): tag is DocumentTagRecord => Boolean(tag));
                    return onUpdateTags?.({
                      todoId: todo.id,
                      tagIds,
                      optimisticTags,
                    });
                  }}
                />
              </div>
            ) : null}
          {!cardEditing && (!modern || expanded || inlineProgressEditing) ? subitemControls : null}
          {cardEditing ? <Button className="todo-card__finish-edit" size="sm"
            onMouseDown={(event) => { if (contentEditing) event.preventDefault(); }}
            onClick={async () => {
              // Commit before collapsing; keep the draft and controls available on failure.
              if (await contentEditorRef.current?.commit()) setCardEditing(false);
            }}>收起</Button> : null}
        </div>
      </div>
    </article>
  );
}

function TodoHistoryProgressItem({
  progress,
  internalReferenceContext,
  editable,
  bordered,
  showCheckbox = false,
  visualState = null,
  onUpdateProgress,
  onToggleStatus,
  onDeleteProgress,
  onError,
  onOpenInternalReference,
  onOpenContactMention,
  onEditingChange,
  onContinueAdding,
}: {
  progress: TodoProgressRecord;
  internalReferenceContext: InternalReferenceContext;
  editable: boolean;
  bordered: boolean;
  showCheckbox?: boolean;
  visualState?: ProgressVisualState;
  onUpdateProgress: (
    progressId: number,
    payload: { content: string; progressDate: string; dueDate?: string | null; status?: TodoRecord["status"] },
  ) => Promise<unknown> | void;
  onToggleStatus?: (
    progressId: number,
    nextStatus: TodoRecord["status"],
  ) => Promise<unknown> | void;
  onDeleteProgress: (progressId: number) => Promise<unknown> | void;
  onError?: (message: string) => void;
  onOpenInternalReference?: (reference: InternalReferenceTarget) => Promise<boolean> | boolean;
  onOpenContactMention?: (mention: ContactMentionTarget) => Promise<boolean> | boolean;
  onContinueAdding: () => void;
  onEditingChange: (progressId: number, editing: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(progress.content);
  const [saving, setSaving] = useState(false);
  const [optimisticProgress, setOptimisticProgress] = useState<TodoProgressRecord | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const saveInFlightRef = useRef(false);
  const displayProgress = optimisticProgress ?? progress;
  const progressContextActions: ContextMenuAction[] = [
    ...(editable
      ? [{
          icon: Pencil,
          label: "编辑子项",
          onSelect: () => {
            if (!saving) {
              setEditing(true);
            }
          },
        }]
      : []),
    {
      icon: Trash2,
      label: "删除子项",
      tone: "danger" as const,
      onSelect: () => {
        void onDeleteProgress(progress.id);
      },
    },
  ];

  useEffect(() => {
    if (!editing) {
      setDraft(displayProgress.content);
    }
  }, [displayProgress.content, editing]);

  useEffect(() => {
    onEditingChange(progress.id, editing);
    return () => onEditingChange(progress.id, false);
  }, [editing, onEditingChange, progress.id]);

  useEffect(() => {
    if (!optimisticProgress) {
      return;
    }

    if (
      progress.content === optimisticProgress.content &&
      progress.progressDate === optimisticProgress.progressDate &&
      (progress.dueDate ?? null) === (optimisticProgress.dueDate ?? null) &&
      progress.status === optimisticProgress.status
    ) {
      setOptimisticProgress(null);
    }
  }, [optimisticProgress, progress]);

  async function handleSave(reason?: "enter" | "blur") {
    if (saveInFlightRef.current) {
      return;
    }

    const normalizedDraft = normalizeProgressDraft(draft).trim();
    const currentContent = displayProgress.content.trim();
    if (!normalizedDraft || /^@(?:\d{4}|\d{8})$/u.test(normalizedDraft)) {
      setEditing(false);
      return;
    }

    const parsed = parseProgressInput(
      normalizedDraft,
      new Date(),
      displayProgress.progressDate,
      displayProgress.dueDate,
    );
    if (!parsed.ok) {
      onError?.(parsed.error);
      return;
    }

    if (
      parsed.content === currentContent &&
      parsed.progressDate === displayProgress.progressDate
      && parsed.dueDate === (displayProgress.dueDate ?? null)
    ) {
      setEditing(false);
      if (reason === "enter") onContinueAdding();
      return;
    }

    saveInFlightRef.current = true;
    setSaving(true);
    setOptimisticProgress({
      ...displayProgress,
      content: parsed.content,
      progressDate: parsed.progressDate,
      dueDate: parsed.dueDate,
      status: progress.status ?? "unfinished",
    });
    setEditing(false);
    try {
      await onUpdateProgress(progress.id, {
        content: parsed.content,
        progressDate: parsed.progressDate,
        ...(parsed.dueDate ? { dueDate: parsed.dueDate } : {}),
        status: progress.status ?? "unfinished",
      });
      if (reason === "enter") onContinueAdding();
    } catch (error) {
      setOptimisticProgress(null);
      setEditing(true);
      throw error;
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  function handleToggleSubItem() {
    const nextStatus = progress.status === "finished" ? "unfinished" : "finished";
    if (onToggleStatus) {
      return onToggleStatus(progress.id, nextStatus);
    }
    return onUpdateProgress(progress.id, {
      content: progress.content,
      progressDate: progress.progressDate,
      ...(progress.dueDate ? { dueDate: progress.dueDate } : {}),
      status: nextStatus,
    });
  }

  if (editing) {
    return (
      <div
        className={cn(
          "todo-progress-item todo-progress-item--editing",
          bordered && "todo-progress-item--bordered",
        )}
      >
        <div className="todo-subtask-editor-row todo-progress-item__editor-shell">
          <span className="todo-subtask-editor-row__check-placeholder" aria-hidden="true" />
          <div className="relative min-w-0 flex-1">
            <TodoProgressTextEditor
              value={draft}
              autoFocus
              disabled={saving}
              placeholder="输入子任务，Enter 添加下一项"
              internalReferenceContext={internalReferenceContext}
              onChange={setDraft}
              onCommit={(reason) => {
                void handleSave(reason);
              }}
              onCancel={() => setEditing(false)}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <article
      className={cn(
        "todo-progress-item",
        bordered && "todo-progress-item--bordered",
        visualState && `todo-progress-item--${visualState}`,
      )}
      data-state={[
        displayProgress.status === "finished" ? "finished" : "unfinished",
        visualState ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      onContextMenu={(event) => {
        event.stopPropagation();
        if (progressContextActions.length === 0 || ignoreTodoMenuTarget(event.target)) {
          return;
        }
        event.preventDefault();
        setContextMenu({ x: event.clientX, y: event.clientY });
      }}
      onKeyDown={event => {
        if (!isContextMenuKey(event)) return;
        event.stopPropagation();
        if (progressContextActions.length === 0 || ignoreTodoMenuTarget(event.target)) return;
        event.preventDefault();
        const target = event.target instanceof HTMLElement ? event.target : event.currentTarget;
        const rect = target.getBoundingClientRect();
        setContextMenu({ x: rect.left, y: rect.bottom });
      }}
    >
      <div className="flex min-w-0 items-start gap-2">
        {showCheckbox ? (
          <ShadcnButton variant="layout" size="layout"
            type="button"
            className="todo-progress-item__check mt-0.5"
            aria-label={
              displayProgress.status === "finished" ? "标记子项未完成" : "标记子项完成"
            }
            aria-pressed={displayProgress.status === "finished"}
            disabled={saving}
            onClick={() => {
              void handleToggleSubItem();
            }}
          >
            <span className="todo-progress-item__check-ring">
              <span className="todo-progress-item__check-glyph" aria-hidden="true">
                {displayProgress.status === "finished" ? <Check size={11} /> : null}
              </span>
            </span>
          </ShadcnButton>
        ) : null}
        <p
          role={editable ? "button" : undefined}
          tabIndex={editable ? 0 : undefined}
          aria-label={editable ? displayProgress.content : undefined}
          className={cn(
            "todo-progress-item__text min-w-0 flex-1",
            displayProgress.status === "finished" && "text-text-soft line-through",
          )}
          onClick={() => {
            if (editable && !saving) {
              setEditing(true);
            }
          }}
          onKeyDown={(event) => {
            if (!editable || saving) {
              return;
            }

            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setEditing(true);
            }
          }}
        >
          <span className="todo-progress-item__text-inner">
            <InternalReferenceInlineText
              value={displayProgress.content}
              className="break-words"
              variant="todo-inline"
              onOpenInternalReference={onOpenInternalReference}
              onOpenContactMention={onOpenContactMention}
            />
            {displayProgress.dueDate ? <TodoDueDate value={displayProgress.dueDate} /> : null}
          </span>
        </p>
      </div>
      {contextMenu ? (
        <ActionContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          ariaLabel="Todo 子项操作"
          onClose={() => setContextMenu(null)}
          actions={progressContextActions}
        />
      ) : null}
    </article>
  );
}

function normalizeProgressDraft(value: string) {
  return value.replace(/\r?\n+/gu, " ");
}

function ignoreTodoMenuTarget(target: EventTarget | null) {
  return shouldIgnoreContextMenuTarget(target) || (target instanceof Element && Boolean(target.closest('[role="menu"], select')));
}

function isContextMenuKey(event: { key: string; shiftKey: boolean; defaultPrevented: boolean; nativeEvent: { isComposing: boolean } }) {
  return !event.defaultPrevented && !event.nativeEvent.isComposing && (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey));
}
