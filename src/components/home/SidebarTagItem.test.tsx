vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: async () => ({ workspaceId: "fixture-workspace", generation: "open-1" }) } }));
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { SidebarTagItem } from "./SidebarTagItem";

const api = vi.hoisted(() => ({ projectTagUpsert: vi.fn(), projectTagDelete: vi.fn() }));
vi.mock("../../services/projectMindApi", () => ({ projectMindApi: api }));
beforeEach(() => vi.resetAllMocks());
function setup(projectId: number | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const select = vi.fn();
  render(<QueryClientProvider client={client}><SidebarTagItem tag={{ id: 7, label: "原标签", colorKey: "blue" }}
    projectId={projectId} selected onSelect={select} /></QueryClientProvider>);
  return { select, invalidate };
}
it.each([null, 3])("edits a tag in scope %s and refreshes all consumers", async projectId => {
  const user = userEvent.setup();
  const { invalidate } = setup(projectId);
  fireEvent.contextMenu(screen.getByRole("button", { name: "#原标签" }));
  await user.click(screen.getByRole("menuitem", { name: "编辑标签" }));
  const input = screen.getByRole("textbox", { name: "标签名称" });
  await user.clear(input);
  await user.type(input, "新名称{Enter}");
  await waitFor(() => expect(api.projectTagUpsert).toHaveBeenCalledWith({ projectId, id: 7, label: "新名称", colorKey: "blue" }, { workspaceId: "fixture-workspace", generation: "open-1" }));
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["workspace-page"] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["todos"] });
});
it("deletes the selected tag and clears its filter", async () => {
  const user = userEvent.setup();
  const { select } = setup(null);
  fireEvent.contextMenu(screen.getByRole("button", { name: "#原标签" }));
  await user.click(screen.getByRole("menuitem", { name: "删除标签" }));
  expect(api.projectTagDelete).toHaveBeenCalledWith({ projectId: null, tagId: 7 }, { workspaceId: "fixture-workspace", generation: "open-1" });
  await waitFor(() => expect(select).toHaveBeenCalledWith(null));
});
it("cancels an edit with Escape without saving", async () => {
  const user = userEvent.setup();
  setup(3);
  fireEvent.contextMenu(screen.getByRole("button", { name: "#原标签" }));
  await user.click(screen.getByRole("menuitem", { name: "编辑标签" }));
  await user.type(screen.getByRole("textbox", { name: "标签名称" }), "改变{Escape}");
  expect(api.projectTagUpsert).not.toHaveBeenCalled();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

it("navigates the shared tag menu with arrow keys and restores its trigger on Escape", async () => {
  const user = userEvent.setup();
  setup(3);
  const row = screen.getByRole("button", { name: "#原标签" });
  expect(row).toHaveAttribute("data-slot", "button");
  fireEvent.contextMenu(row);
  const edit = screen.getByRole("menuitem", { name: "编辑标签" });
  expect(screen.getByRole("menu", { name: "标签操作" })).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(edit).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "删除标签" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu", { name: "标签操作" })).not.toBeInTheDocument();
  expect(row).toHaveFocus();
  expect(api.projectTagDelete).not.toHaveBeenCalled();
});

it.each([{ key: "F10", shiftKey: true }, { key: "ContextMenu" }])("opens the compact tag menu with $key and restores focus on Escape", keys => {
  const { select } = setup(3);
  const row = screen.getByRole("button", { name: "#原标签" });
  row.focus();
  fireEvent.keyDown(row, keys);
  const menu = screen.getByRole("menu", { name: "标签操作" });
  expect(menu).toHaveFocus();
  expect(menu.closest(".context-menu__panel")).toHaveStyle({ width: "140px" });
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(row).toHaveFocus();
  expect(select).not.toHaveBeenCalled();
});
