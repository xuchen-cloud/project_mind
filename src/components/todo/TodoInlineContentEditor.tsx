import { Button as ShadcnButton } from "../../ui/shadcn/button";
import { ListChecks } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";

import { splitContactMentionText, type ContactMentionTarget } from "../../lib/contactMentions";
import type { InternalReferenceTarget } from "../../lib/internalReferences";
import type { ContactRecord, InternalReferenceContext } from "../../lib/types";
import { useContactMentionOptions } from "../../hooks/useContactMentionOptions";
import { ContactMentionPicker, useContactMentionSearch } from "../contact";
import {
  InternalReferenceInlineText,
  InternalReferencePicker,
  useInternalReferenceSearch,
} from "../internal-reference";
import { TagMentionPicker, useTagMentionSearch } from "../tags/TagMentionPicker";
import { TodoReferenceEditor } from "./TodoReferenceEditor";
import { cn } from "../../ui/lib/cn";
import { parseDueDateInput } from "./todo-utils";
import { TodoDueDate } from "./TodoDueDate";
import {
  focusTodoEditorInput,
  handleTodoEditorMentionKeyDown,
  handleTodoEditorReferenceKeyDown,
  handleTodoEditorTagKeyDown,
  insertInternalReferenceToken,
  insertMentionToken,
  insertTagToken,
  resetTodoEditorControllerState,
  useSyncTodoEditorPickerState,
  useTodoEditorController,
} from "./todo-editor-controller";

export interface TodoInlineContentEditorHandle {
  commit: () => Promise<boolean>;
}

export function TodoInlineContentEditor({
  ref,
  value,
  progress,
  dueDate,
  metadataAction,
  editable,
  onSave,
  onError,
  internalReferenceContext,
  onOpenInternalReference,
  onOpenContactMention,
  onEditingChange,
}: {
  ref?: Ref<TodoInlineContentEditorHandle>;
  value: string;
  progress?: { finished: number; total: number; expanded: boolean; onToggle: () => void };
  dueDate?: string | null;
  metadataAction?: ReactNode;
  editable: boolean;
  /** Publishes canonical content before resolving; the mutation owner reports request errors. */
  onSave: (content: string, dueDate?: string | null) => Promise<unknown> | void;
  onError?: (message: string) => void;
  internalReferenceContext?: InternalReferenceContext | null;
  onOpenInternalReference?: (reference: InternalReferenceTarget) => Promise<boolean> | boolean;
  onOpenContactMention?: (mention: ContactMentionTarget) => Promise<boolean> | boolean;
  onEditingChange?: (editing: boolean) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedPulse, setSavedPulse] = useState(false);
  const [optimisticValue, setOptimisticValue] = useState<string | null>(null);
  const [optimisticDueDate, setOptimisticDueDate] = useState<string | null | undefined>(undefined);
  const contactMentionOptions = useContactMentionOptions();
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const skipBlurSaveRef = useRef(false);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const displayValue = optimisticValue ?? value;
  const displayDueDate = optimisticDueDate === undefined ? dueDate : optimisticDueDate;
  const controller = useTodoEditorController({
    draft,
    editing,
    internalReferenceContext,
    canCreateMentions: Boolean(contactMentionOptions.onCreateContact),
  });
  const { results: referenceResults, loading: referenceLoading } = useInternalReferenceSearch({
    open: controller.referencePickerOpen,
    query: controller.referenceTrigger?.query ?? "",
    context: internalReferenceContext,
    limit: 8,
  });
  const { results: mentionResults, loading: mentionLoading } = useContactMentionSearch({
    open: controller.mentionPickerOpen,
    query: controller.mentionTrigger?.query ?? "",
    limit: 8,
  });
  const mentionOptionCount =
    mentionResults.length + (controller.mentionCreatable ? 1 : 0);
  const { results: tagResults, loading: tagLoading } = useTagMentionSearch({
    open: controller.tagPickerOpen,
    query: controller.tagTrigger?.query ?? "",
    projectId: internalReferenceContext?.projectId,
    limit: 8,
  });

  useSyncTodoEditorPickerState({
    referencePickerOpen: controller.referencePickerOpen,
    referenceQuery: controller.referenceTrigger?.query,
    referenceResultCount: referenceResults.length,
    mentionPickerOpen: controller.mentionPickerOpen,
    mentionQuery: controller.mentionTrigger?.query,
    mentionOptionCount,
    tagPickerOpen: controller.tagPickerOpen,
    tagQuery: controller.tagTrigger?.query,
    tagResultCount: tagResults.length,
    setControllerState: controller.setControllerState,
  });

  useEffect(() => {
    if (!editing && !saving) {
      setDraft(displayValue);
      controller.setControllerState((current) => ({
        ...current,
        ...resetTodoEditorControllerState(),
      }));
    }
  }, [controller.setControllerState, displayValue, editing, saving]);

  useEffect(() => {
    onEditingChange?.(editing);
  }, [editing, onEditingChange]);

  useEffect(() => {
    if (!savedPulse) {
      return;
    }
    const timer = window.setTimeout(() => setSavedPulse(false), 160);
    return () => window.clearTimeout(timer);
  }, [savedPulse]);

  useImperativeHandle(ref, () => ({ commit: handleSave }));

  function handleSave(): Promise<boolean> {
    if (saveInFlightRef.current) return saveInFlightRef.current;
    if (!editing) return Promise.resolve(true);
    const request = performSave().finally(() => { saveInFlightRef.current = null; });
    saveInFlightRef.current = request;
    return request;
  }

  async function performSave(): Promise<boolean> {
    const next = draft.replace(/\r?\n+/gu, " ").trim();
    const currentValue = displayValue.trim();
    if (!next) {
      setDraft(displayValue);
      setEditing(false);
      return true;
    }
    const parsed = parseDueDateInput(next, new Date(), dueDate);
    if (!parsed.ok) {
      onError?.(parsed.error);
      return false;
    }
    if (parsed.content === currentValue && parsed.dueDate === (dueDate ?? null)) {
      setEditing(false);
      return true;
    }
    setSaving(true);
    setOptimisticValue(parsed.content);
    setOptimisticDueDate(parsed.dueDate);
    setEditing(false);
    try {
      if (parsed.dueDate) {
        await onSave(parsed.content, parsed.dueDate);
      } else {
        await onSave(parsed.content);
      }
      // TodoModule confirms its canonical cache before this promise resolves.
      setOptimisticValue(null);
      setOptimisticDueDate(undefined);
      setSavedPulse(true);
      return true;
    } catch {
      // The mutation owner has reported the failure; preserve the exact input for retry.
      setOptimisticValue(null);
      setOptimisticDueDate(undefined);
      setEditing(true);
      return false;
    } finally {
      setSaving(false);
    }
  }

  function handleReferenceSelect(reference: Parameters<typeof insertInternalReferenceToken>[2]) {
    if (!controller.referenceTrigger) {
      return;
    }

    const { nextValue, nextSelection } = insertInternalReferenceToken(
      draft,
      controller.referenceTrigger,
      reference,
    );
    setDraft(nextValue);
    controller.setControllerState((current) => ({
      ...current,
      selectionStart: nextSelection,
      dismissedTriggerKey: null,
    }));
    focusTodoEditorInput(editorRef.current);
  }

  function handleTagSelect(tag: Parameters<typeof insertTagToken>[2]) {
    if (!controller.tagTrigger) {
      return;
    }

    const { nextValue, nextSelection } = insertTagToken(draft, controller.tagTrigger, tag);
    setDraft(nextValue);
    controller.setControllerState((current) => ({
      ...current,
      selectionStart: nextSelection,
      dismissedTagKey: controller.tagTriggerKey,
    }));
    focusTodoEditorInput(editorRef.current);
  }

  function handleMentionSelect(contact: ContactRecord) {
    if (!controller.mentionTrigger) {
      return;
    }

    const { nextValue, nextSelection } = insertMentionToken(
      draft,
      controller.mentionTrigger,
      contact,
    );
    setDraft(nextValue);
    controller.setControllerState((current) => ({
      ...current,
      selectionStart: nextSelection,
      dismissedMentionKey: controller.mentionTriggerKey,
    }));
    focusTodoEditorInput(editorRef.current);
  }

  function handleMentionCreate(name: string) {
    if (!controller.mentionTrigger || !contactMentionOptions.onCreateContact || !name.trim()) {
      return;
    }

    const trigger = controller.mentionTrigger;
    void Promise.resolve(contactMentionOptions.onCreateContact(name.trim())).then((target) => {
      if (!target) {
        return;
      }

      const { nextValue, nextSelection } = insertMentionToken(draft, trigger, target);
      setDraft(nextValue);
      controller.setControllerState((current) => ({
        ...current,
        selectionStart: nextSelection,
        dismissedMentionKey: controller.mentionTriggerKey,
      }));
      focusTodoEditorInput(editorRef.current);
    });
  }

  if (editing) {
    return (
      <div className="relative">
        <TodoReferenceEditor
          editorRef={editorRef}
          value={draft}
          selectionOffset={controller.controllerState.selectionStart}
          containerClassName="todo-inline-editor"
          autoFocus
          disabled={saving}
          textClassName="todo-body-text"
          onChange={(nextValue, nextSelection) => {
            setDraft(nextValue);
            controller.setControllerState((current) => ({
              ...current,
              selectionStart: nextSelection,
            }));
          }}
          onSelectionChange={(selectionStart) =>
            controller.setControllerState((current) => ({ ...current, selectionStart }))
          }
          onBlur={() => {
            if (skipBlurSaveRef.current) {
              skipBlurSaveRef.current = false;
              return;
            }
            void handleSave();
          }}
          onKeyDown={(event) => {
            if (
              handleTodoEditorMentionKeyDown({
                event,
                open: controller.mentionPickerOpen,
                optionCount: mentionOptionCount,
                creatable: controller.mentionCreatable,
                createIndex: mentionResults.length,
                activeIndex: controller.controllerState.mentionActiveIndex,
                triggerKey: controller.mentionTriggerKey,
                setControllerState: controller.setControllerState,
                onSelect: () =>
                  handleMentionSelect(
                    mentionResults[controller.controllerState.mentionActiveIndex] ??
                      mentionResults[0],
                  ),
                onCreate: () => handleMentionCreate(controller.mentionCreateName),
              })
            ) {
              return;
            }

            if (
              handleTodoEditorReferenceKeyDown({
                event,
                open: controller.referencePickerOpen,
                resultCount: referenceResults.length,
                triggerKey: controller.referenceTriggerKey,
                setControllerState: controller.setControllerState,
                onSelect: () =>
                  handleReferenceSelect(
                    referenceResults[controller.controllerState.referenceActiveIndex] ??
                      referenceResults[0],
                  ),
              })
            ) {
              return;
            }

            if (
              handleTodoEditorTagKeyDown({
                event,
                open: controller.tagPickerOpen,
                resultCount: tagResults.length,
                triggerKey: controller.tagTriggerKey,
                setControllerState: controller.setControllerState,
                onSelect: () =>
                  handleTagSelect(
                    tagResults[controller.controllerState.tagActiveIndex] ?? tagResults[0],
                  ),
              })
            ) {
              return;
            }

            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              skipBlurSaveRef.current = true;
              setDraft(displayValue);
              setEditing(false);
              event.currentTarget.blur();
            }
          }}
        />
        <InternalReferencePicker
          open={controller.referencePickerOpen}
          loading={referenceLoading}
          results={referenceResults}
          activeIndex={controller.controllerState.referenceActiveIndex}
          anchorRef={editorRef}
          onHoverIndex={(referenceActiveIndex) =>
            controller.setControllerState((current) => ({ ...current, referenceActiveIndex }))
          }
          onSelect={handleReferenceSelect}
        />
        <ContactMentionPicker
          open={controller.mentionPickerOpen}
          loading={mentionLoading}
          results={mentionResults}
          activeIndex={controller.controllerState.mentionActiveIndex}
          query={controller.mentionTrigger?.query ?? ""}
          canCreate={controller.mentionCreatable}
          anchorRef={editorRef}
          onHoverIndex={(mentionActiveIndex) =>
            controller.setControllerState((current) => ({ ...current, mentionActiveIndex }))
          }
          onSelect={handleMentionSelect}
          onCreate={handleMentionCreate}
        />
        <TagMentionPicker
          open={controller.tagPickerOpen}
          loading={tagLoading}
          results={tagResults}
          activeIndex={controller.controllerState.tagActiveIndex}
          query={controller.tagTrigger?.query ?? ""}
          canCreate={false}
          anchorRef={editorRef}
          onHoverIndex={(tagActiveIndex) =>
            controller.setControllerState((current) => ({ ...current, tagActiveIndex }))
          }
          onSelect={handleTagSelect}
        />
      </div>
    );
  }

  // Split only the read view. The editor retains the original token positions.
  const segments = progress ? splitContactMentionText(displayValue) : [];
  // Only the final run of mentions belongs in the metadata row.
  let trailingStart = segments.length;
  while (trailingStart > 0) {
    const segment = segments[trailingStart - 1];
    if (segment.type === "text" && segment.text.trim()) break;
    trailingStart--;
  }
  const contacts = segments.slice(trailingStart).filter(segment => segment.type === "mention");
  const headline = contacts.length
    ? segments.slice(0, trailingStart).map(segment => segment.type === "text" ? segment.text : segment.token).join("").trimEnd()
    : displayValue;
  return (
    <div
      role={editable ? "button" : undefined}
      tabIndex={editable ? 0 : undefined}
      aria-label={editable ? headline || contacts.map(contact => contact.mention.label).join("、") : undefined}
      className={cn(
        "todo-inline-content w-full bg-transparent whitespace-pre-wrap break-words",
        savedPulse && "todo-inline-content--saved",
      )}
      onClick={() => {
        if (editable && !saving) {
          setEditing(true);
        }
      }}
      onKeyDown={(event) => {
        if (!editable || saving || event.target !== event.currentTarget) {
          return;
        }

        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          setEditing(true);
        }
      }}
    >
      <InternalReferenceInlineText
        value={headline}
        variant="todo-inline"
        onOpenInternalReference={onOpenInternalReference}
        onOpenContactMention={onOpenContactMention ?? contactMentionOptions.onOpenContact}
      />
      {progress ? (
        contacts.length || displayDueDate || progress.total || metadataAction ? <span className="todo-task-meta">
          {contacts.map(contact => <InternalReferenceInlineText key={contact.key} value={contact.token}
            variant="todo-contact" onOpenContactMention={onOpenContactMention ?? contactMentionOptions.onOpenContact} />)}
          {displayDueDate && <TodoDueDate value={displayDueDate} />}
          {metadataAction}
          {progress.total > 0 && <ShadcnButton variant="layout" size="layout" type="button" className="todo-task-meta__progress"
            aria-expanded={progress.expanded}
            aria-label={`${progress.expanded ? "收起" : "展开"}子任务，已完成 ${progress.finished} / ${progress.total}`}
            onClick={event => { event.stopPropagation(); progress.onToggle(); }}>
            <ListChecks size={16} aria-hidden="true" />{progress.finished} / {progress.total}
          </ShadcnButton>}
        </span> : null
      ) : displayDueDate ? <TodoDueDate value={displayDueDate} /> : null}
    </div>
  );
}
