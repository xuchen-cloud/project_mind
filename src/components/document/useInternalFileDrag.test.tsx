import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useInternalFileDrag } from "./useInternalFileDrag";
const payload = (id: number) => JSON.stringify({ documentId: id, projectId: 7, expectedVersionNumber: 3 });
function Panel({ move, scopeKey = "one" }: { move: ReturnType<typeof vi.fn>; scopeKey?: string }) {
  const root = useRef<HTMLDivElement>(null); const hint = useInternalFileDrag({ elementRef: root, scopeKey, projectId: 7, onMove: move });
  return <div ref={root}><button data-file-selection-key="file:a" data-file-selection-kind="file" data-file-selection-path="a.md" data-file-drop-target={payload(1)} aria-pressed="true">a.md</button><button data-file-selection-key="file:b" data-file-selection-kind="file" data-file-selection-path="b.md" data-file-drop-target={payload(2)} aria-pressed="true">b.md</button><span data-file-internal-target="folder">移动到目录</span><span data-file-internal-target="">移动到根</span><span data-file-internal-choose>选择目录</span><span data-file-drop-move>外部移入</span>{hint}</div>;
}
function pointer(type: string, target: Element, x = 0, y = 0) { const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }); Object.defineProperty(event, "pointerId", { value: 1 }); fireEvent(target, event); }
const hit = (element: Element) => Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => element });
afterEach(() => vi.restoreAllMocks());
it("requires movement and a prior explicit target hit then moves the selected normal files", () => {
  const move = vi.fn(); render(<Panel move={move} />); const row = screen.getByText("a.md"), target = screen.getByText("移动到目录");
  pointer("pointerdown", row); pointer("pointerup", target); expect(move).not.toHaveBeenCalled();
  hit(target); pointer("pointerdown", row); pointer("pointermove", target, 20, 0); expect(screen.getByRole("status")).toHaveTextContent("移动 2 个文件到 folder");
  pointer("pointerup", target, 20, 0); expect(move).toHaveBeenCalledWith([{ documentId: 1, sourceRelative: "a.md", expectedVersionNumber: 3 }, { documentId: 2, sourceRelative: "b.md", expectedVersionNumber: 3 }], "folder");
});
it("supports root and directory picker targets but never external move targets", () => {
  const move = vi.fn(); render(<Panel move={move} />);
  for (const [name, expected] of [["移动到根", ""], ["选择目录", null], ["外部移入", undefined]] as const) {
    const target = screen.getByText(name); hit(target); pointer("pointerdown", screen.getByText("a.md")); pointer("pointermove", target, 20); pointer("pointerup", target, 20);
    if (expected === undefined) expect(move).toHaveBeenCalledTimes(2); else expect(move).toHaveBeenLastCalledWith(expect.any(Array), expected);
  }
});
it.each(["scroll", "blur", "escape", "scope"])("cancels on %s without opening a file", reason => {
  const move = vi.fn(), click = vi.fn(); const view = render(<Panel move={move} />); const row = screen.getByText("a.md"); row.addEventListener("click", click); const target = screen.getByText("移动到目录"); hit(target);
  pointer("pointerdown", row); pointer("pointermove", target, 20);
  if (reason === "scroll") fireEvent.scroll(row); if (reason === "blur") fireEvent(window, new Event("blur")); if (reason === "escape") fireEvent.keyDown(document, { key: "Escape" }); if (reason === "scope") view.rerender(<Panel move={move} scopeKey="two" />);
  pointer("pointerup", target, 20); fireEvent.click(row); expect(move).not.toHaveBeenCalled(); expect(click).not.toHaveBeenCalled();
});
it("rejects unready files, directories and mixed directory selections", () => {
  const move = vi.fn(); render(<Panel move={move} />); const row = screen.getByText("a.md"), target = screen.getByText("移动到目录"); hit(target);
  screen.getByText("b.md").dataset.fileSelectionKind = "directory";
  pointer("pointerdown", row); pointer("pointermove", target, 20); pointer("pointerup", target, 20); expect(move).not.toHaveBeenCalled();
  screen.getByText("b.md").setAttribute("aria-pressed", "false"); row.removeAttribute("data-file-drop-target");
  pointer("pointerdown", row); pointer("pointermove", target, 20); pointer("pointerup", target, 20); expect(move).not.toHaveBeenCalled();
});
it("cancels synchronous layout mutation and a target removed before pointerup", () => {
  const move = vi.fn(); render(<Panel move={move} />); const row = screen.getByText("a.md"), target = screen.getByText("移动到目录"); hit(target);
  pointer("pointerdown", row); pointer("pointermove", target, 20); target.style.marginTop = "20px";
  pointer("pointerup", target, 20); expect(move).not.toHaveBeenCalled();
  pointer("pointerdown", row); pointer("pointermove", target, 20); target.remove(); pointer("pointerup", document.body, 20); expect(move).not.toHaveBeenCalled();
});
it("does not consume an ordinary click and refuses a drop first hit only on pointerup", () => {
  const move = vi.fn(); render(<Panel move={move} />); const row = screen.getByText("a.md"); const click = vi.fn(); row.addEventListener("click", click);
  pointer("pointerdown", row); pointer("pointerup", row); fireEvent.click(row); expect(click).toHaveBeenCalledOnce();
  hit(document.body); pointer("pointerdown", row); pointer("pointermove", row, 20);
  const target = screen.getByText("移动到目录"); hit(target); pointer("pointerup", target, 20); expect(move).not.toHaveBeenCalled();
});
