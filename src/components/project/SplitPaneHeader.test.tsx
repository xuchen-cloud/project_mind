import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SplitPaneHeader } from "./SplitPaneHeader";
import type { ProjectContentLayout } from "../../lib/project-content-layout";

const layout: ProjectContentLayout = {
  panes: [{ id: "left", tabIds: [], selectedTabId: null }, { id: "right", tabIds: ["history"], selectedTabId: "history" }],
  tabs: [{ id: "history", object: { kind: "session-history", id: 1, title: "会话历史" }, view: {} }],
  focusedPaneId: "right", ratio: 0.5,
};
describe("SplitPaneHeader", () => {
  it("shows home and dispatches left pane actions", () => {
    const onSwap = vi.fn(), onSingle = vi.fn();
    render(<SplitPaneHeader pane={layout.panes[0]} layout={layout} onPick={vi.fn()} onSwap={onSwap} onSingle={onSingle} />);
    expect(screen.getByText("首页")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "交换两栏位置" }));
    fireEvent.click(screen.getByRole("button", { name: "单独查看" }));
    expect(onSwap).toHaveBeenCalledOnce(); expect(onSingle).toHaveBeenCalledOnce();
  });
  it("offers all open tabs, including history from the other pane", () => {
    const onPick = vi.fn();
    render(<SplitPaneHeader pane={layout.panes[0]} layout={layout} onPick={onPick} onSwap={vi.fn()} onSingle={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "切换本栏内容：首页" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "会话历史" }));
    expect(onPick).toHaveBeenCalledWith("history");
  });
  it("renders history in the focused right pane without swap", () => {
    render(<SplitPaneHeader pane={layout.panes[1]} layout={layout} onPick={vi.fn()} onSwap={vi.fn()} onSingle={vi.fn()} />);
    expect(screen.getByText("会话历史")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "交换两栏位置" })).toBeNull();
  });
});
