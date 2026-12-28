import { useLayoutMode } from "../../state/layout-mode";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { HomeCover } from "./HomeCover";
import { WorkspaceTopBar } from "../layout/WorkspaceTopBar";
import { readHomeIdentity, writeHomeIdentity, type HomeIdentityValue } from "./homeIdentity";

vi.mock("./homeIdentity", () => ({
  readHomeIdentity: vi.fn(), writeHomeIdentity: vi.fn(), resizeHomeCover: vi.fn(),
}));
const saved: HomeIdentityValue = { cover: "forest", positionX: 24, positionY: 65, icon: "Compass" };
beforeEach(() => {
  useLayoutMode.setState({ mode: "classic" });
  vi.mocked(readHomeIdentity).mockReset().mockResolvedValue(saved);
  vi.mocked(writeHomeIdentity).mockReset().mockResolvedValue(undefined);
});

function renderProject() {
  return render(<>
    <WorkspaceTopBar projects={[{ id: 2, name: "Beta", rootPath: "/beta", kind: "normal", status: "active", quickNote: "", isArchived: false, createdAt: "", updatedAt: "", openTodoCount: 0 }]}
      activeProjectId={2} searchInput="" searchResults={[]} searching={false} onSearchInput={vi.fn()} onOpenProject={vi.fn()}
      onOpenWorkspace={vi.fn()} onSwitchWorkspace={vi.fn()} onOpenSettings={vi.fn()} onSearchSelect={vi.fn()} />
    <HomeCover identityKey="project:/beta" defaultIcon="Compass" canEditIcon title="Beta" />
  </>);
}

it("edits the project icon directly and updates the tab without changing its cover", async () => {
  const user = userEvent.setup();
  renderProject();
  const tab = screen.getByRole("tab", { name: "Beta" });
  await waitFor(() => expect(tab.querySelector('.lucide-compass')).toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: "修改项目图标" }));
  const dialog = screen.getByRole("dialog", { name: "修改项目图标" });
  expect(within(dialog).queryByText("内置封面")).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "目标" }));
  vi.mocked(readHomeIdentity).mockResolvedValue({ ...saved, icon: "Target" });
  await user.click(within(dialog).getByRole("button", { name: "保存", exact: true }));
  await waitFor(() => expect(writeHomeIdentity).toHaveBeenCalledWith("project:/beta", { ...saved, icon: "Target" }));
  await waitFor(() => expect(tab.querySelector('.lucide-target')).toBeInTheDocument());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("does not persist a cancelled icon selection", async () => {
  const user = userEvent.setup();
  renderProject();
  await user.click(screen.getByRole("button", { name: "修改项目图标" }));
  await user.click(screen.getByRole("button", { name: "目标" }));
  await user.click(screen.getByRole("button", { name: "取消" }));
  expect(writeHomeIdentity).not.toHaveBeenCalled();
  expect(screen.getByRole("tab", { name: "Beta" }).querySelector('.lucide-compass')).toBeInTheDocument();
});

it("uses a plain modern title only without a saved cover and preserves the title node across modes", async () => {
  useLayoutMode.setState({ mode: "modern" });
  vi.mocked(readHomeIdentity).mockResolvedValue(null);
  render(<HomeCover identityKey="project:/new" defaultIcon="Compass" canEditIcon title={<input aria-label="项目名称" defaultValue="新项目" />} />);
  const input = screen.getByRole("textbox", { name: "项目名称" });
  await waitFor(() => expect(input.closest("header")).toHaveAttribute("data-plain", "true"));
  expect(screen.getByRole("button", { name: "编辑封面" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "修改项目图标" })).toBeInTheDocument();
  act(() => useLayoutMode.setState({ mode: "classic" }));
  expect(screen.getByRole("textbox", { name: "项目名称" })).toBe(input);
  expect(input.closest("header")).toHaveAttribute("data-plain", "false");
});
it("keeps an explicitly saved built-in cover in modern mode", async () => {
  useLayoutMode.setState({ mode: "modern" });
  render(<HomeCover identityKey="project:/saved" defaultIcon="Compass" title="已保存项目" />);
  await waitFor(() => expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "false"));
});

it("preserves a saved custom image in modern mode", async () => {
  useLayoutMode.setState({ mode: "modern" });
  vi.mocked(readHomeIdentity).mockResolvedValue({ ...saved, cover: "custom", customDataUrl: "data:image/png;base64,c2F2ZWQ=" });
  render(<HomeCover identityKey="project:/custom" defaultIcon="Compass" title="自选封面" />);
  await waitFor(() => expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "false"));
  expect(screen.getByRole("banner").style.getPropertyValue("--home-cover-image")).toContain("data:image/png;base64,c2F2ZWQ=");
});

it("keeps a new project's default cover independent from its first saved icon and remount", async () => {
  const user = userEvent.setup();
  useLayoutMode.setState({ mode: "modern" });
  vi.mocked(readHomeIdentity).mockResolvedValue(null);
  const view = render(<HomeCover identityKey="project:/new" defaultIcon="Compass" canEditIcon title="新项目" />);
  await user.click(screen.getByRole("button", { name: "修改项目图标" }));
  await user.click(screen.getByRole("button", { name: "目标" }));
  await user.click(screen.getByRole("button", { name: "保存", exact: true }));
  await waitFor(() => expect(writeHomeIdentity).toHaveBeenCalledWith("project:/new", { cover: "default", positionX: 50, positionY: 50, icon: "Target" }));
  expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "true");
  const value = vi.mocked(writeHomeIdentity).mock.calls[0][1];
  view.unmount();
  vi.mocked(readHomeIdentity).mockResolvedValue(value);
  render(<HomeCover identityKey="project:/new" defaultIcon="Compass" canEditIcon title={<input aria-label="项目名称" defaultValue="新项目" />} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "修改项目图标" }).querySelector('.lucide-target')).toBeInTheDocument());
  const title = screen.getByRole("textbox", { name: "项目名称" });
  expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "true");
  act(() => useLayoutMode.setState({ mode: "classic" }));
  expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "false");
  expect(screen.getByRole("textbox", { name: "项目名称" })).toBe(title);
});

it("removes a custom cover while retaining its icon, persists no image, and restores editor focus", async () => {
  const user = userEvent.setup();
  const custom = { ...saved, cover: "custom" as const, icon: "Target", customDataUrl: "data:image/png;base64,c2F2ZWQ=" };
  vi.mocked(readHomeIdentity).mockResolvedValue(custom);
  const view = render(<HomeCover identityKey="project:/custom" defaultIcon="Compass" canEditIcon title="自选封面" />);
  const edit = screen.getByRole("button", { name: "编辑封面" });
  await user.click(edit);
  await user.click(screen.getByRole("button", { name: "无封面", exact: true }));
  expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  expect(screen.queryByTitle("拖动图片调整裁切位置")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "保存", exact: true }));
  const removed = { cover: "none", positionX: 24, positionY: 65, icon: "Target" } as HomeIdentityValue;
  await waitFor(() => expect(writeHomeIdentity).toHaveBeenCalledWith("project:/custom", removed));
  expect(edit).toHaveFocus();
  expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "true");
  expect(screen.getByRole("banner").style.getPropertyValue("--home-cover-image")).toBe("none");
  view.unmount();
  vi.mocked(readHomeIdentity).mockResolvedValue(removed);
  render(<HomeCover identityKey="project:/custom" defaultIcon="Compass" canEditIcon title="自选封面" />);
  await user.click(screen.getByRole("button", { name: "修改项目图标" }));
  await user.click(screen.getByRole("button", { name: "指南针" }));
  await user.click(screen.getByRole("button", { name: "保存", exact: true }));
  await waitFor(() => expect(writeHomeIdentity).toHaveBeenLastCalledWith("project:/custom", { ...removed, icon: "Compass" }));
  act(() => useLayoutMode.setState({ mode: "modern" }));
  expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "true");
});

it("cancels cover removal and can explicitly select the alpine cover in modern mode", async () => {
  const user = userEvent.setup();
  useLayoutMode.setState({ mode: "modern" });
  render(<HomeCover identityKey="project:/saved" defaultIcon="Compass" canEditIcon title="已保存项目" />);
  await user.click(screen.getByRole("button", { name: "编辑封面" }));
  await user.click(screen.getByRole("button", { name: "无封面", exact: true }));
  await user.click(screen.getByRole("button", { name: "取消" }));
  expect(writeHomeIdentity).not.toHaveBeenCalled();
  expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "false");
  await user.click(screen.getByRole("button", { name: "编辑封面" }));
  expect(screen.getByRole("button", { name: "森林" })).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: "雪山" }));
  expect(screen.getAllByRole("slider")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "保存", exact: true }));
  await waitFor(() => expect(writeHomeIdentity).toHaveBeenCalledWith("project:/saved", { ...saved, cover: "alpine" }));
  expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "false");
});


it.each([
  { ...saved, cover: "alpine" as const },
  { ...saved, cover: "custom" as const, customDataUrl: "data:image/png;base64,c2F2ZWQ=" },
])("preserves an explicitly saved $cover cover when editing only its icon", async (value) => {
  const user = userEvent.setup();
  useLayoutMode.setState({ mode: "modern" });
  vi.mocked(readHomeIdentity).mockResolvedValue(value);
  render(<HomeCover identityKey="project:/saved" defaultIcon="Compass" canEditIcon title="已保存项目" />);
  await user.click(screen.getByRole("button", { name: "修改项目图标" }));
  await user.click(screen.getByRole("button", { name: "目标" }));
  await user.click(screen.getByRole("button", { name: "保存", exact: true }));
  await waitFor(() => expect(writeHomeIdentity).toHaveBeenCalledWith("project:/saved", { ...value, icon: "Target" }));
  expect(screen.getByRole("banner")).toHaveAttribute("data-plain", "false");
});

it("does not edit a fallback while the project's saved cover is still loading", async () => {
  let finish!: (value: HomeIdentityValue) => void;
  vi.mocked(readHomeIdentity).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<HomeCover identityKey="project:/loading" defaultIcon="Compass" canEditIcon title="正在加载" />);
  const icon = screen.getByRole("button", { name: "修改项目图标" });
  const cover = screen.getByRole("button", { name: "编辑封面" });
  expect(icon).toBeDisabled();
  expect(cover).toBeDisabled();
  await act(async () => finish(saved));
  expect(icon).toBeEnabled();
  expect(cover).toBeEnabled();
});
