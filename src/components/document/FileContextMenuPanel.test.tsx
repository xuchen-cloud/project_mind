import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FileContextMenuPanel } from "./FileContextMenuPanel";

function renderMenu(onClose = vi.fn()) {
  return render(<FileContextMenuPanel x={20} y={20} menuRef={createRef()} onClose={onClose}>
    <div><button role="menuitem">打开</button><button role="menuitem" disabled>重命名</button><button role="menuitem">删除</button></div>
    <input aria-label="新增标签" defaultValue="标签" />
    <button aria-label="移除标签">×</button>
  </FileContextMenuPanel>);
}

describe("FileContextMenuPanel", () => {
  it("focuses the menu and navigates enabled actions with arrows and boundary keys", () => {
    renderMenu();
    const menu = screen.getByRole("menu", { name: "文件操作" });
    const first = screen.getByRole("menuitem", { name: "打开" });
    const last = screen.getByRole("menuitem", { name: "删除" });
    expect(menu).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "ArrowDown" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Home" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "End" });
    expect(last).toHaveFocus();
  });

  it("leaves focus on the menu when all actions are disabled", () => {
    render(<FileContextMenuPanel x={20} y={20} menuRef={createRef()} onClose={vi.fn()}>
      <button role="menuitem" disabled>重命名</button>
    </FileContextMenuPanel>);
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(menu).toHaveFocus();
  });

  it("closes with Escape and restores the opener focus", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const close = vi.fn();
    renderMenu(close);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("preserves text editing, tag button keys, and handled Escape events", () => {
    const close = vi.fn();
    renderMenu(close);
    const input = screen.getByRole("textbox");
    input.focus();
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
      expect(fireEvent.keyDown(input, { key })).toBe(true);
      expect(input).toHaveFocus();
    }
    const tagButton = screen.getByRole("button", { name: "移除标签" });
    tagButton.focus();
    expect(fireEvent.keyDown(tagButton, { key: "ArrowDown" })).toBe(true);
    expect(tagButton).toHaveFocus();
    input.addEventListener("keydown", event => { event.preventDefault(); event.stopPropagation(); });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
  });
});
