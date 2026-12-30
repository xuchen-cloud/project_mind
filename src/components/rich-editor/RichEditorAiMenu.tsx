import { Textarea } from "../../ui/shadcn/textarea";
import "./editor-controls.css";
import { useEffect, useRef, useState } from "react";

import { PopoverPanel } from "../../ui/components";

import { createPortal } from "react-dom";
import { useContextMenuPosition } from "../../ui/components/useContextMenuPosition";

interface RichEditorAiMenuProps {
  x: number;
  y: number;
  disabledReason?: string | null;
  onClose: () => void;
  onSubmitPrompt: (prompt: string) => void;
  targetType?: "text" | "image";
}

export function RichEditorAiMenu({
  x,
  y,
  disabledReason,
  onClose,
  onSubmitPrompt,
  targetType = "text",
}: RichEditorAiMenuProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [prompt, setPrompt] = useState("");

  useEffect(() => {
    setPrompt("");
  }, [x, y]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented) {
        onClose();
      }
    };

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const position = useContextMenuPosition(rootRef, x, y, 256);
  const submitDisabled =
    Boolean(disabledReason) || prompt.trim().length === 0;

  return createPortal(
    <PopoverPanel
      ref={rootRef}
      onPointerDown={event => event.stopPropagation()}
      role="dialog"
      aria-label="AI 编辑菜单"
      className="context-menu__panel rich-editor__ai-menu fixed z-[80] w-64 rounded-[8px] border p-1 outline-none backdrop-blur-[18px]"
      style={{ ...position, overflowY: "auto" }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="rich-editor__ai-menu-prompt">
        <Textarea data-appearance="layout"
          className="rich-editor__ai-menu-input"
          placeholder={targetType === "image" ? "使用 AI 解读图片" : "使用 AI 编辑"}
          value={prompt}
          disabled={Boolean(disabledReason)}
          rows={2}
          autoFocus
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
              return;
            }

            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
              return;
            }

            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (submitDisabled) {
                return;
              }
              onSubmitPrompt(prompt.trim());
            }
          }}
        />
        <div className="rich-editor__ai-menu-footer">
          <span className="rich-editor__ai-menu-hint">
            {disabledReason ?? "Enter 提交，Shift+Enter 换行"}
          </span>
        </div>
      </div>
    </PopoverPanel>, document.body,
  );
}
