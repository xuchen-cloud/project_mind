import { fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import todoStyles from "./todo.css?raw";
import appStyles from "../../styles/app.css?raw";
import { TodoReferenceEditor, setTodoReferenceEditorSelection } from "./TodoReferenceEditor";

const token = "@[contact:17|林岚]";

function setup(value = `请 ${token} 确认`) {
  const change = vi.fn();
  const selection = vi.fn();
  const keydown = vi.fn();
  function Editor() {
    const ref = useRef<HTMLDivElement | null>(null);
    const [draft, setDraft] = useState(value);
    const [offset, setOffset] = useState<number | null>(null);
    return <TodoReferenceEditor value={draft} editorRef={ref} autoFocus textClassName="todo-body-text"
      selectionOffset={offset} onSelectionChange={(position) => { selection(position); setOffset(position); }} onKeyDown={keydown}
      onChange={(next, position) => { change(next, position); setDraft(next); setOffset(position); }} />;
  }
  const view = render(<Editor />);
  return { ...view, editor: screen.getByRole("textbox"), change, selection, keydown };
}

describe("TodoReferenceEditor contact atoms", () => {
  it("shows names while serializing the original contact ID beside internal references", () => {
    const { editor, change } = setup(`请 ${token} 确认 [[note:23|纪要]]`);
    expect(editor).toHaveTextContent("请 林岚 确认 记录纪要");
    expect(editor).not.toHaveTextContent("contact:");
    const chip = editor.querySelector<HTMLElement>('[data-type="contact-mention"]')!;
    expect(chip).toHaveAttribute("contenteditable", "false");
    expect(chip).toHaveAttribute("data-contact-id", "17");
    editor.firstChild!.textContent = "请尽快 ";
    fireEvent.input(editor);
    expect(change).toHaveBeenLastCalledWith(`请尽快 ${token} 确认 [[note:23|纪要]]`, expect.any(Number));
  });

  it("renders a selectable inline contact label for native caret navigation", () => {
    const { editor } = setup(`培训 ${token}`);
    const style = document.createElement("style");
    style.textContent = appStyles.match(/\.contact-mention-chip \{[^}]*\}/)![0] + todoStyles;
    document.head.append(style);
    try {
      const chip = editor.querySelector<HTMLElement>('[data-type="contact-mention"]')!;
      expect(chip).toHaveAttribute("contenteditable", "false");
      expect(getComputedStyle(chip).display).toBe("inline");
      expect(getComputedStyle(chip).whiteSpace).toBe("nowrap");
      // Disabling selection avoids Chromium's inline-flex caret trap but loses
      // the name when copying. Keep selection on the label and editor intact.
      expect(getComputedStyle(chip).userSelect).not.toBe("none");
      expect(getComputedStyle(editor).userSelect).not.toBe("none");
    } finally {
      style.remove();
    }
  });

  it("maps caret positions across a name chip using storage offsets", () => {
    const { editor, selection } = setup();
    const root = editor as HTMLDivElement;
    setTodoReferenceEditorSelection(root, 2 + token.length);
    fireEvent.mouseUp(root);
    expect(selection).toHaveBeenLastCalledWith(2 + token.length);
    expect(window.getSelection()!.anchorNode).toBe(root);
    expect(window.getSelection()!.anchorOffset).toBe(2);
    setTodoReferenceEditorSelection(root, 2);
    fireEvent.mouseUp(root);
    expect(selection).toHaveBeenLastCalledWith(2);
  });

  it("removes a selected contact atom without leaving storage fragments", () => {
    const { editor, change } = setup();
    const chip = editor.querySelector('[data-type="contact-mention"]')!;
    const range = document.createRange();
    range.selectNode(chip);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    range.deleteContents();
    fireEvent.input(editor);
    expect(change).toHaveBeenLastCalledWith("请  确认", 2);
    expect(editor).not.toHaveTextContent("林岚");
  });

  it("preserves a noncollapsed selection through an ordinary rerender and replaces it on paste", () => {
    const { editor, change } = setup();
    const text = editor.lastChild!;
    const range = document.createRange();
    range.setStart(text, 1); range.setEnd(text, 3);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    fireEvent.mouseUp(editor);
    expect(window.getSelection()!.toString()).toBe("确认");
    fireEvent.paste(editor, { clipboardData: { getData: () => "复核" } });
    expect(change).toHaveBeenLastCalledWith(`请 ${token} 复核`, 2 + token.length + 3);
  });

  it("does not commit or reset a Chinese composition and emits its final text once", () => {
    const { editor, change, keydown } = setup();
    fireEvent.compositionStart(editor);
    editor.lastChild!.textContent = " 确认中";
    fireEvent.input(editor, { isComposing: true });
    fireEvent.keyDown(editor, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(change).not.toHaveBeenCalled();
    expect(keydown).not.toHaveBeenCalled();
    fireEvent.compositionEnd(editor);
    expect(change).toHaveBeenCalledWith(`请 ${token} 确认中`, expect.any(Number));
    expect(editor).toHaveTextContent("林岚");
    expect(editor).not.toHaveTextContent("contact:");
  });
});
