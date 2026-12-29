import { useMemo, useState } from "react";
import type { ProjectTagRecord } from "../../lib/types";
import { EntityTagEditor } from "./EntityTagEditor";

interface TagAutocompletePickerProps {
  projectId: number | null;
  availableTags: ProjectTagRecord[];
  selectedTagIds: number[];
  busy?: boolean;
  compact?: boolean;
  placeholder?: string;
  onChange: (tagIds: number[]) => Promise<unknown> | void;
  onCreated?: (tag: ProjectTagRecord) => void;
  onPendingChange?: (pending: boolean) => void;
}

export function TagAutocompletePicker({
  projectId,
  availableTags,
  selectedTagIds,
  busy = false,
  compact = false,
  placeholder = "#标签",
  onChange,
  onCreated,
  onPendingChange,
}: TagAutocompletePickerProps) {
  const [createdTags, setCreatedTags] = useState<ProjectTagRecord[]>([]);
  const tags = useMemo(
    () => [...availableTags, ...createdTags.filter((tag) => !availableTags.some((available) => available.id === tag.id))],
    [availableTags, createdTags],
  );
  const selectedTags = useMemo(
    () => selectedTagIds
      .map((id) => tags.find((tag) => tag.id === id))
      .filter((tag): tag is ProjectTagRecord => tag !== undefined),
    [tags, selectedTagIds],
  );

  return (
    <EntityTagEditor
      appearance="autocomplete"
      projectId={projectId}
      availableTags={tags}
      tags={selectedTags}
      busy={busy}
      compact={compact}
      inputPlaceholder={placeholder}
      onChange={onChange}
      onPendingChange={onPendingChange}
      onCreated={(tag) => {
        setCreatedTags((current) => [...current.filter((item) => item.id !== tag.id), tag]);
        onCreated?.(tag);
      }}
    />
  );
}
