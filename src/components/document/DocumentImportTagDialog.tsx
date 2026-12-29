import { useState } from "react";
import type { ProjectTagRecord } from "../../lib/types";
import { Button, Dialog } from "../../ui/components";
import { TagAutocompletePicker } from "../tags/TagAutocompletePicker";

interface DocumentImportTagDialogProps {
  projectId: number | null;
  paths: string[];
  tags: ProjectTagRecord[];
  selectedTagIds: number[];
  onChangeSelectedTagIds: (tagIds: number[]) => void;
  onClose: () => void;
  onConfirm: () => void;
}

export function DocumentImportTagDialog({
  projectId,
  paths,
  tags,
  selectedTagIds,
  onChangeSelectedTagIds,
  onClose,
  onConfirm,
}: DocumentImportTagDialogProps) {
  const [tagCommitPending, setTagCommitPending] = useState(false);

  return (
    <Dialog
      open
      title="选择导入标签"
      description={`所选标签将应用到全部 ${paths.length} 个文件。`}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="button" variant="primary" disabled={tagCommitPending} onClick={onConfirm}>
            开始导入
          </Button>
        </>
      }
      widthClassName="max-w-lg"
    >
      <div className="grid min-w-0 gap-4">
        <div className="min-w-0 rounded-[var(--radius-8)] border border-border bg-bg-subtle px-3 py-3">
          <p className="text-ui font-medium text-text-muted">本次文件</p>
          <div className="mt-2 grid min-w-0 gap-1 text-ui text-text-soft">
            {paths.slice(0, 4).map((path) => (
              <p key={path} className="min-w-0 truncate" title={path}>
                {path}
              </p>
            ))}
            {paths.length > 4 ? <p>另外还有 {paths.length - 4} 个文件</p> : null}
          </div>
        </div>

        <TagAutocompletePicker
          projectId={projectId}
          availableTags={tags}
          selectedTagIds={selectedTagIds}
          placeholder="#输入或选择标签"
          onChange={onChangeSelectedTagIds}
          onPendingChange={setTagCommitPending}
        />

        <p className="text-ui text-text-soft">也可以不选标签，直接导入。</p>
      </div>
    </Dialog>
  );
}
