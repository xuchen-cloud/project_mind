import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { projectMindApi } from "../../services/projectMindApi";
const sessions = vi.hoisted(() => ({
  error: undefined as Error | undefined,
  entries: [] as [unknown[], { items: { id: string; title: string }[] }][],
}));
vi.mock("../../services/projectContentApi", () => ({
  openProjectContent: vi.fn(async () => ({})),
}));
import { openProjectContent } from "../../services/projectContentApi";
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    error: sessions.error,
    data: { workspaceId: "workspace", generation: "generation" },
  }),
  useQueryClient: () => ({ getQueriesData: () => sessions.entries }),
  queryOptions: (value: unknown) => value,
}));
import { LayoutSearchDialog } from "./LayoutSearchDialog";
vi.mock("../../services/projectMindApi", () => ({
  projectMindApi: {
    workspaceSearch: vi.fn(async () => [
      {
        kind: "note",
        id: 8,
        projectId: 9,
        title: "未打开项目记录",
        subtitle: "项目九",
        matchedText: "内容",
      },
    ]),
  },
}));
beforeEach(() => {
  sessions.entries = [];
  sessions.error = undefined;
  vi.clearAllMocks();
});
it("searches all workspace projects and selects with keyboard", async () => {
  const select = vi.fn();
  render(
    <>
      <LayoutSearchDialog
        workspaceRoot="/work"
        workspaceName="工作区"
        activeProjectId={3}
        initialScope="workspace"
        projects={[]}
        onClose={vi.fn()}
        onSelect={select}
      />
    </>,
  );
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "内容" } });
  await screen.findByText("未打开项目记录");
  expect(projectMindApi.workspaceSearch).toHaveBeenLastCalledWith({
    query: "内容",
  });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(select).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: 9 }),
  );
  fireEvent.click(screen.getByRole("radio", { name: "本项目" }));
  await waitFor(() =>
    expect(projectMindApi.workspaceSearch).toHaveBeenLastCalledWith({
      query: "内容",
      projectId: 3,
    }),
  );
});
it("restores focus when closed", () => {
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();
  const close = vi.fn();
  const view = render(
    <>
      <LayoutSearchDialog
        workspaceRoot="/work"
        workspaceName="工作区"
        activeProjectId={null}
        initialScope="workspace"
        projects={[]}
        onClose={close}
        onSelect={vi.fn()}
      />
    </>,
  );
  fireEvent.keyDown(document, { key: "Escape" });
  expect(close).toHaveBeenCalled();
  view.unmount();
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});

it("filters other project records from project scope and restores them after scope switch", async () => {
  render(
    <LayoutSearchDialog
      workspaceRoot="/work"
      workspaceName="工作区"
      activeProjectId={3}
      initialScope="project"
      projects={[]}
      onClose={vi.fn()}
      onSelect={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "内容" } });
  await waitFor(() =>
    expect(projectMindApi.workspaceSearch).toHaveBeenCalledWith({
      query: "内容",
      projectId: 3,
    }),
  );
  await screen.findByText("没有找到匹配结果");
  expect(screen.queryByText("未打开项目记录")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "整个工作区" }));
  await screen.findByText("未打开项目记录");
  expect(projectMindApi.workspaceSearch).toHaveBeenLastCalledWith({
    query: "内容",
  });
});

it("finds cached sessions by scope and opens the selected conversation with Enter", async () => {
  sessions.entries = [
    [
      ["agent", "session-summaries", "workspace", "generation", 3],
      { items: [{ id: "session-three", title: "项目三讨论" }] },
    ],
    [
      ["agent", "session-summaries", "workspace", "generation", 9],
      { items: [{ id: "session-nine", title: "项目九讨论" }] },
    ],
  ];
  const close = vi.fn();
  render(
    <LayoutSearchDialog
      workspaceRoot="/work"
      workspaceName="工作区"
      activeProjectId={3}
      initialScope="project"
      projects={[]}
      onClose={close}
      onSelect={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "会话" }));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "讨论" } });
  expect(screen.getByText("项目三讨论")).toBeInTheDocument();
  expect(screen.queryByText("项目九讨论")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "整个工作区" }));
  expect(screen.getByText("项目九讨论")).toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  await waitFor(() =>
    expect(openProjectContent).toHaveBeenCalledWith({
      workspaceRoot: "/work",
      projectId: 9,
      object: { kind: "session", id: "session-nine", title: "项目九讨论" },
    }),
  );
  expect(close).toHaveBeenCalled();
});

it("keeps empty workspace projects to one name and omits the project itself in project scope", () => {
  const projects = [
    { id: 3, name: "唯一项目" },
  ] as import("../../lib/types").ProjectListItem[];
  render(
    <LayoutSearchDialog
      workspaceRoot="/empty-test"
      workspaceName="工作区"
      activeProjectId={3}
      initialScope="workspace"
      projects={projects}
      onClose={vi.fn()}
      onSelect={vi.fn()}
    />,
  );
  const option = screen.getByRole("option");
  expect(option).toHaveTextContent(/^唯一项目$/);
  fireEvent.click(screen.getByRole("radio", { name: "本项目" }));
  expect(screen.queryByRole("option")).not.toBeInTheDocument();
  expect(screen.getByText("输入关键词搜索工作区内容")).toBeInTheDocument();
});

it("returns selection to an available row after classification changes during search", async () => {
  render(
    <LayoutSearchDialog
      workspaceRoot="/work"
      workspaceName="工作区"
      activeProjectId={3}
      initialScope="workspace"
      projects={[]}
      onClose={vi.fn()}
      onSelect={vi.fn()}
    />,
  );
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "内容" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  await screen.findByText("未打开项目记录");
  fireEvent.click(screen.getByRole("button", { name: "文件" }));
  expect(input).not.toHaveAttribute("aria-activedescendant");
  fireEvent.click(screen.getByRole("button", { name: "全部" }));
  expect(screen.getByRole("option")).toHaveAttribute("aria-selected", "true");
  expect(input).toHaveFocus();
});

it("keeps binding failures visible while editing the query", () => {
  sessions.error = new Error("binding unavailable");
  render(
    <LayoutSearchDialog
      workspaceRoot="/failure"
      workspaceName="工作区"
      activeProjectId={null}
      initialScope="workspace"
      projects={[]}
      onClose={vi.fn()}
      onSelect={vi.fn()}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent("binding unavailable");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "内容" } });
  expect(screen.getByRole("alert")).toHaveTextContent("binding unavailable");
});


it("deduplicates cached sessions and excludes them from an empty query", () => {
  const entry: (typeof sessions.entries)[number] = [
    ["agent", "session-summaries", "workspace", "generation", 3],
    { items: [{ id: "same", title: "重复讨论" }] },
  ];
  sessions.entries = [entry, entry];
  render(<LayoutSearchDialog workspaceRoot="/dedup" workspaceName="工作区" activeProjectId={3} initialScope="project" projects={[]} onClose={vi.fn()} onSelect={vi.fn()} />);
  expect(screen.queryByText("重复讨论")).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "讨论" } });
  expect(screen.getAllByText("重复讨论")).toHaveLength(1);
});

it("wraps ArrowUp through recent content and opens the selected last item", async () => {
  const { rememberVisit } = await import("../../state/layout-recents");
  rememberVisit("/recent-keyboard", 3, { kind: "session", id: "older", title: "较早会话" });
  rememberVisit("/recent-keyboard", 3, { kind: "session", id: "newer", title: "最新会话" });
  render(<LayoutSearchDialog workspaceRoot="/recent-keyboard" workspaceName="工作区" activeProjectId={3} initialScope="project" projects={[]} onClose={vi.fn()} onSelect={vi.fn()} />);
  const input = screen.getByRole("combobox");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(openProjectContent).toHaveBeenCalledWith(expect.objectContaining({ object: expect.objectContaining({ id: "older" }) })));
});
