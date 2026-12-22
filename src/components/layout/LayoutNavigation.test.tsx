import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LayoutDock, LayoutStart } from "./LayoutNavigation";

it("keeps workspace and settings outside the project scroller even with nine projects", () => {
  const home = vi.fn(), activate = vi.fn(), switcher = vi.fn(), hide = vi.fn();
  const projects = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: "项目 " + (i + 1) }));
  render(<LayoutDock projects={projects} activeProjectId={3} onOpenProject={activate}
    onOpenWorkspace={home} onShowProjects={switcher} onHide={hide} onOpenSettings={vi.fn()}
    onProjectPointerDown={vi.fn()} onProjectContextMenu={vi.fn()} />);
  const list = screen.getByRole("region", { name: "已打开的项目" });
  expect(within(list).getAllByRole("button")).toHaveLength(9);
  expect(within(list).queryByRole("button", { name: "工作区首页" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "工作区首页" }));
  fireEvent.click(screen.getByRole("button", { name: "项目 9" }));
  fireEvent.click(screen.getByRole("button", { name: "项目 9，查看已打开的项目" }));
  fireEvent.click(screen.getByRole("button", { name: "隐藏整个侧栏" }));
  expect(home).toHaveBeenCalledOnce();
  expect(activate).toHaveBeenCalledWith(9);
  expect(switcher).toHaveBeenCalledOnce();
  expect(hide).toHaveBeenCalledOnce();
});

it("can still go home or change projects with both sidebars hidden", () => {
  const home = vi.fn(), switcher = vi.fn(), restore = vi.fn();
  render(<LayoutStart hidden projectName="门店" onRestore={restore} onShowProjects={switcher} onOpenWorkspace={home} />);
  fireEvent.click(screen.getByRole("button", { name: "工作区首页" }));
  fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
  fireEvent.click(screen.getByRole("button", { name: "显示侧栏" }));
  expect(home).toHaveBeenCalledOnce();
  expect(switcher).toHaveBeenCalledOnce();
  expect(restore).toHaveBeenCalledOnce();
});
