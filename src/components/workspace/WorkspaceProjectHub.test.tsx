import { render, screen, fireEvent } from "@testing-library/react";
import { WorkspaceProjectHub } from "./WorkspaceProjectHub";
import { describe, expect, it, vi } from "vitest";
import { selectHubProjects } from "./WorkspaceProjectHub";
import type { ProjectListItem } from "../../lib/types";
vi.mock("../../state/layout-recents", () => ({
  useRecentProjects: () => [
    { projectId: 1, visitedAt: 100, content: { title: "最近记录" } },
  ],
}));
vi.mock("../markdown/scrollEdges", () => ({ watchEdges: () => () => {} }));
const projects = [
  { id: 1, name: "B", updatedAt: "2026-01-01" },
  { id: 2, name: "A", updatedAt: "2026-02-01" },
] as ProjectListItem[];
describe("workspace project hub", () => {
  it("filters by actual open tabs", () => {
    expect(
      selectHubProjects(projects, [1], "open", false).map((p) => p.id),
    ).toEqual([1]);
    expect(
      selectHubProjects(projects, [1], "closed", false).map((p) => p.id),
    ).toEqual([2]);
  });
  it("sorts by project name when selected", () => {
    expect(
      selectHubProjects(projects, [], "all", true).map((p) => p.id),
    ).toEqual([2, 1]);
  });
});

it("renders all projects and routes search, resume and management actions", () => {
  const open = vi.fn(),
    search = vi.fn(),
    manage = vi.fn();
  render(
    <WorkspaceProjectHub
      name="工作区"
      workspaceRoot="/work"
      projects={projects}
      opened={[1]}
      onOpen={open}
      onSearch={search}
      onManage={manage}
      onCreate={vi.fn()}
      onSwitch={vi.fn()}
      pending={false}
    />,
  );
  expect(screen.getByText("最近记录")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /继续 B/ }));
  expect(open).toHaveBeenCalledWith(1);
  fireEvent.click(screen.getByRole("button", { name: /搜索项目/ }));
  expect(search).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "工作区记录" }));
  expect(manage).toHaveBeenCalledWith("records");
  expect(screen.getByRole("heading", { name: "工作区" })).toBeVisible();
  for (const [name, section] of [["速记","quick"],["文件","files"],["管理项目","manage"]]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(manage).toHaveBeenLastCalledWith(section);
  }
  fireEvent.click(screen.getByRole("radio", { name: /未打开 1/ }));
  expect(
    screen.queryByRole("button", { name: /B，已打开/ }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /A，未打开/ })).toBeInTheDocument();
});
