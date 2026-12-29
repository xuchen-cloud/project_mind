import { HomeSidebarList } from "../home/HomeSidebarList";
import { Badge } from "../../ui/shadcn/badge";
import { Input } from "../../ui/shadcn/input";
import { Button } from "../../ui/shadcn/button";
import { withWorkspaceBinding } from "../../lib/workspace-operation";
import { useQueryClient } from "@tanstack/react-query";
import "./entity-tags.css";
import "../../ui/components/recommendation.css";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { Circle, Plus, X } from "lucide-react";

import { tagColorValue } from "../../lib/constants";
import { colorKeyForTagLabel, findTagByLabel } from "../../lib/tags";
import type { DocumentTagRecord, ProjectTagRecord } from "../../lib/types";
import { projectMindApi } from "../../services/projectMindApi";
import { AnchoredPicker } from "../../ui/components/AnchoredPicker";
import { cn } from "../../ui/lib/cn";

interface EntityTagEditorProps {
  appearance?: "default" | "autocomplete";
  revealInput?: boolean;
  projectId?: number | null;
  availableTags: ProjectTagRecord[];
  tags: DocumentTagRecord[];
  busy?: boolean;
  compact?: boolean;
  mode?: "full" | "edit" | "display";
  inputRef?: Ref<HTMLInputElement>;
  inputPlaceholder?: string;
  onChange: (tagIds: number[]) => Promise<unknown> | void;
  onCreated?: (tag: ProjectTagRecord) => void;
  onPendingChange?: (pending: boolean) => void;
  onCommitSettled?: (error: unknown | null) => void;
  onCommitNavigation?: (reason: "tab" | "enter") => Promise<unknown> | void;
}

export function EntityTagEditor({
  appearance = "default",
  revealInput = false,
  projectId,
  availableTags,
  tags,
  busy = false,
  compact = false,
  mode = "full",
  inputRef,
  inputPlaceholder = "新增标签",
  onChange,
  onCreated,
  onPendingChange,
  onCommitSettled,
  onCommitNavigation,
}: EntityTagEditorProps) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const listId = useId();
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const selectedIds = useMemo(() => new Set(tags.map((tag) => tag.id)), [tags]);
  const query = input.trim().replace(/^#/, "");
  const canRemove = mode !== "display";
  const canCreate = mode === "full";
  const suggestions = useMemo(() => {
    if (!canCreate || !input.trim()) return [];
    const existing = findTagByLabel(availableTags, query);
    if (existing && selectedIds.has(existing.id)) return [];
    return buildTagSuggestions(availableTags, selectedIds, query);
  }, [availableTags, canCreate, input, query, selectedIds]);

  const suggestionsOpen = suggestions.length > 0;
  const selectedIndex = Math.min(activeIndex, Math.max(0, suggestions.length - 1));

  useEffect(() => {
    if (suggestionsOpen) document.getElementById(`${listId}-${suggestions[selectedIndex].id}`)?.scrollIntoView?.({ block: "nearest" });
  }, [listId, selectedIndex, suggestions, suggestionsOpen]);

  const commitLabel = async (rawLabel: string) => {
    const label = rawLabel.trim().replace(/^#/, "");
    if (!label || busy || creating) return false;

    setError(null);
    setCreating(true);
    onPendingChange?.(true);
    let commitError: unknown | null = null;
    try {
      const existing = findTagByLabel(availableTags, label);
      const tag = existing ?? await createTag(label);
      if (!tag || selectedIds.has(tag.id)) {
        setInput("");
        return true;
      }

      await onChange([...tags.map((item) => item.id), tag.id]);
      setInput("");
      return true;
    } catch (error) {
      commitError = error;
      setError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setCreating(false);
      onPendingChange?.(false);
      onCommitSettled?.(commitError);
    }
  };

  const handleInputRef = (node: HTMLInputElement | null) => {
    localInputRef.current = node;
    setRef(inputRef, node);
  };

  const createTag = async (label: string) => {
    const tag = await withWorkspaceBinding(queryClient, binding => projectMindApi.projectTagUpsert({
      projectId: projectId ?? null,
      label,
      colorKey: colorKeyForTagLabel(label),
    }, binding));
    onCreated?.(tag);
    return tag;
  };

  const inputLabel = suggestions[selectedIndex]?.label ?? query;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (suggestionsOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setActiveIndex((selectedIndex + (event.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void commitLabel(inputLabel).then((committed) => {
        if (committed) onCommitNavigation?.("enter");
      });
      return;
    }

    if (event.key === "Tab" && query) {
      event.preventDefault();
      void commitLabel(inputLabel).then((committed) => {
        if (committed) {
          localInputRef.current?.focus();
          onCommitNavigation?.("tab");
        }
      });
      return;
    }

    if (event.key === "Escape" && (input.length > 0 || error)) {
      event.preventDefault();
      event.stopPropagation();
      setInput("");
      setError(null);
    }
  };

  return (
    <div className="relative entity-tag-list min-w-0 items-center">
      {tags.map((tag) => (
        canRemove ? (
          <Button
            variant="layout"
            size="layout"
            key={tag.id}
            type="button"
            aria-label={`移除标签 ${tag.label}`}
            className={cn(
              appearance === "autocomplete"
                ? "tag-autocomplete-chip inline-flex items-center gap-1 rounded-[var(--radius-6)] bg-bg-subtle px-1.5 py-0.5 text-caption text-text-muted hover:bg-bg-hover hover:text-text"
                : "entity-tag-chip",
              "entity-tag-chip--interactive max-w-[12rem]",
            )}
            disabled={busy || creating}
            title={`#${tag.label}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={async () => {
              setError(null);
              try {
                await onChange(tags.filter((item) => item.id !== tag.id).map((item) => item.id));
              } catch (failure) {
                setError(failure instanceof Error ? failure.message : String(failure));
              }
            }}
          >
            {appearance === "autocomplete" ? (
              <>
                <Circle
                  size={8}
                  className="tag-autocomplete-chip__classic shrink-0 fill-current"
                  style={{ color: tagColorValue(tag.colorKey) }}
                  aria-hidden="true"
                />
                <span className="tag-autocomplete-chip__hash" aria-hidden="true">#</span>
              </>
            ) : <span aria-hidden="true">#</span>}
            <span className="truncate">{tag.label}</span>
            <X size={10} aria-hidden="true" />
          </Button>
        ) : (
          <Badge
            variant="secondary"
            key={tag.id}
            title={`#${tag.label}`}
            className="entity-tag-chip max-w-[12rem]"
          >
            <span aria-hidden="true">#</span>
            <span className="truncate">{tag.label}</span>
          </Badge>
        )
      ))}
      {canCreate ? (
        <span className={revealInput ? "entity-tag-input-slot" : "contents"}>
          <label
            data-has-input={input.length > 0 || undefined}
            className={cn(
              appearance === "autocomplete"
                ? "tag-autocomplete-input entity-tag-chip--input inline-flex min-w-0 items-center gap-1 rounded-[var(--radius-6)] border border-transparent px-1.5 py-0.5 text-caption text-text-soft"
                : "entity-tag-chip entity-tag-chip--input",
              revealInput && "entity-tag-chip--reveal",
              compact ? "max-w-[10rem]" : "max-w-[16rem]",
            )}
          >
            {appearance === "autocomplete" ? <Plus size={11} aria-hidden="true" /> : <span aria-hidden="true">#</span>}
            <Input
              data-appearance="layout"
              ref={handleInputRef}
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-text-soft"
              value={input}
              disabled={busy || creating}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={suggestionsOpen}
              aria-controls={suggestionsOpen ? listId : undefined}
              aria-activedescendant={suggestionsOpen ? `${listId}-${suggestions[selectedIndex].id}` : undefined}
              aria-label="新增标签"
              placeholder={appearance === "autocomplete" ? inputPlaceholder : inputPlaceholder.replace(/^#\s*/, "")}
              onChange={(event) => { setInput(event.target.value); setActiveIndex(0); }}
              onKeyDown={handleKeyDown}
              onBlur={() => {
                if (query) void commitLabel(query);
              }}
            />
          </label>
        </span>
      ) : null}
      {suggestionsOpen ? (
        <AnchoredPicker anchorRef={localInputRef}>
          <div className="tag-mention-picker recommendation-panel">
            <HomeSidebarList label="标签建议">
              <div id={listId} role="listbox" aria-label="标签建议">
                {suggestions.map((tag, index) => (
                  <Button
                    variant="layout"
                    size="layout"
                    key={tag.id}
                    type="button"
                    id={`${listId}-${tag.id}`}
                    role="option"
                    aria-selected={selectedIndex === index}
                    tabIndex={-1}
                    disabled={busy || creating}
                    onMouseEnter={() => setActiveIndex(index)}
                    className="recommendation-item"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void commitLabel(tag.label)}
                  >
                    <span className="recommendation-row">
                      <span className="recommendation-icon" aria-hidden="true">#</span>
                      <span className="recommendation-title recommendation-copy">{tag.label}</span>
                    </span>
                  </Button>
                ))}
              </div>
            </HomeSidebarList>
          </div>
        </AnchoredPicker>
      ) : null}
      {error ? <p role="alert" className="basis-full min-w-0 text-ui text-danger break-words">{error}</p> : null}
    </div>
  );
}

function setRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) {
    return;
  }

  if (typeof ref === "function") {
    ref(value);
    return;
  }

  ref.current = value;
}

export function buildTagSuggestions(
  availableTags: ProjectTagRecord[],
  selectedIds: Set<number>,
  query: string,
) {
  if (!query) {
    return availableTags.filter((tag) => !selectedIds.has(tag.id)).slice(0, 5);
  }
  const normalized = query.toLocaleLowerCase("zh-Hans-CN");
  const matches: ProjectTagRecord[] = [];
  for (const tag of availableTags) {
    if (selectedIds.has(tag.id)) continue;
    const label = tag.label.toLocaleLowerCase("zh-Hans-CN");
    if (label === normalized) matches.unshift(tag);
    else if (matches.length < 5 && label.includes(normalized)) matches.push(tag);
  }
  return matches.slice(0, 5);
}
