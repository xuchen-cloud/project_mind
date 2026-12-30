import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RichEditorAiMenu } from "./RichEditorAiMenu";

it("keeps the measured AI prompt inside the viewport and leaves Escape to the IME during composition", () => {
  const close = vi.fn();
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(148);
  try {
    render(<RichEditorAiMenu x={window.innerWidth} y={window.innerHeight} onClose={close} onSubmitPrompt={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveStyle({ top: `${window.innerHeight - 160}px` });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape", isComposing: true });
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
  } finally {
    height.mockRestore();
  }
});
