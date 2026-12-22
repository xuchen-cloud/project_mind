import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useAgentPanelStore } from "../../state/agent-panel-store";
import { useUiStore } from "../../state/ui-store";
import { LayoutPanelActions } from "./LayoutPanelActions";
vi.mock("../home/LazySidebarSessions", () => ({
  LazySidebarSessions: () => <div>历史会话列表</div>,
}));
beforeEach(() => {
  useAgentPanelStore.getState().clearWorkspace();
  useUiStore.setState({ todoRailCollapsed: false });
});
it("opens a compact conversation sidebar and switches mutually to todos", () => {
  render(<LayoutPanelActions workspaceRoot="/work" projectId={3} />);
  fireEvent.click(screen.getByRole("button", { name: "会话" }));
  expect(useAgentPanelStore.getState()).toMatchObject({
    open: true,
    expanded: false,
  });
  expect(useUiStore.getState().todoRailCollapsed).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "待办" }));
  expect(useAgentPanelStore.getState().open).toBe(false);
  expect(useUiStore.getState().todoRailCollapsed).toBe(false);
});
it("shows searchable managed session history separately", () => {
  render(<LayoutPanelActions workspaceRoot="/work" projectId={null} />);
  fireEvent.click(screen.getByRole("button", { name: "会话" }));
  fireEvent.click(screen.getByRole("button", { name: "会话历史" }));
  expect(screen.getByRole("dialog", { name: "会话历史" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "查找会话" })).toBeInTheDocument();
  expect(screen.getByText("历史会话列表")).toBeInTheDocument();
});
