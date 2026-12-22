import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { useAgentPanelStore } from "../../state/agent-panel-store";
import { useUiStore } from "../../state/ui-store";
import { LayoutPanelActions } from "./LayoutPanelActions";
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
it("opens directly in compact mode again after closing an expanded conversation", () => {
  render(<LayoutPanelActions workspaceRoot="/work" projectId={null} />);
  const button = screen.getByRole("button", { name: "会话" });
  fireEvent.click(button);
  expect(screen.queryByRole("button", { name: "会话历史" })).toBeNull();
  useAgentPanelStore.getState().toggleExpanded();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(useAgentPanelStore.getState()).toMatchObject({ open: true, expanded: false });
});
