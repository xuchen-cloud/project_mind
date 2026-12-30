import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createUiStoreState, useUiStore } from "../../state/ui-store";
import { useListPinsStore } from "../../state/list-pins-store";
import { ProjectSidebar } from "./ProjectSidebar";
import { queryKeys } from "../../lib/queryKeys";

const moveApi = vi.hoisted(() => ({ move: vi.fn(), projects: vi.fn() }));
vi.mock("../../services/contentOwnerMoveApi", () => ({ moveContentOwner: moveApi.move }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: vi.fn(async () => ({ workspaceId: "w", generation: "g" })) } }));
vi.mock("../../services/projectMindApi", async importOriginal => {
  const actual = await importOriginal<typeof import("../../services/projectMindApi")>();
  return { projectMindApi: { ...actual.projectMindApi, projectsList: moveApi.projects } };
});

function renderWithProviders(ui: React.ReactElement, workspaceRoot?: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  if (workspaceRoot) queryClient.setQueryData(queryKeys.workspaceStatus, { currentWorkspace: { rootPath: workspaceRoot } });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("ProjectSidebar records", () => {
  beforeEach(() => {
    useListPinsStore.setState({ pins: {} });
    useUiStore.setState(createUiStoreState());
  });

  it.each([undefined, "/real-workspace"])("only moves a Project Record when its real Workspace root is available (%s)", async workspaceRoot => {
    moveApi.move.mockReset().mockResolvedValue(undefined);
    moveApi.projects.mockResolvedValue([{ id: 2, name: "目标项目" }]);
    renderWithProviders(<ProjectSidebar project={{ id: 1, name: "Alpha", rootPath: "/project-not-workspace" }}
      records={[{ id: 11, title: "待移动记录", typeLabel: "记录", contentMarkdown: "正文", tags: [], updatedAt: "2026-11-10" }]}
      onOpenProject={vi.fn()} />, workspaceRoot);
    fireEvent.contextMenu(screen.getByText("待移动记录"));
    const move = screen.getByRole("menuitem", { name: "移动到…" });
    if (!workspaceRoot) {
      expect(move).toBeDisabled();
      fireEvent.click(move);
      expect(moveApi.move).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      return;
    }
    fireEvent.click(move);
    fireEvent.click(await screen.findByRole("radio", { name: /目标项目/ }));
    fireEvent.click(screen.getByRole("button", { name: "移动" }));
    await waitFor(() => expect(moveApi.move).toHaveBeenCalledWith({ workspaceRoot, binding: { workspaceId: "w", generation: "g" },
      sourceProjectId: 1, destinationProjectId: 2, object: { kind: "record", id: 11 } }));
  });

  it("calls onOpenRecord when a record title is clicked", async () => {
    const user = userEvent.setup();
    const onOpenRecord = vi.fn();

    renderWithProviders(
      <ProjectSidebar
        project={{
          id: 1,
          name: "Alpha Project",
          rootPath: "/tmp/alpha-project",
          isArchived: false,
        }}
        records={[
          {
            id: 11,
            title: "Kickoff Review",
            typeLabel: "会议记录",
            contentMarkdown: "记录内容",
            tags: [],
            updatedAt: "2026-04-06T08:00:00.000Z",
          },
        ]}
        documents={[]}
        activeRecordId={null}
        onOpenProject={vi.fn()}
        onOpenRecord={onOpenRecord}
        onCreateRecord={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
    );

    await user.click(screen.getByText("Kickoff Review"));
    expect(onOpenRecord).toHaveBeenCalledWith(11);
  });

  it("calls onFocusRecord when a record item is double clicked", () => {
    const onOpenRecord = vi.fn();
    const onFocusRecord = vi.fn();

    renderWithProviders(
      <ProjectSidebar
        project={{
          id: 1,
          name: "Alpha Project",
          rootPath: "/tmp/alpha-project",
          isArchived: false,
        }}
        records={[
          {
            id: 11,
            title: "Kickoff Review",
            typeLabel: "会议记录",
            contentMarkdown: "记录内容",
            tags: [],
            updatedAt: "2026-04-06T08:00:00.000Z",
          },
        ]}
        documents={[]}
        activeRecordId={null}
        onOpenProject={vi.fn()}
        onOpenRecord={onOpenRecord}
        onFocusRecord={onFocusRecord}
        onCreateRecord={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
    );

    fireEvent.doubleClick(screen.getByText("Kickoff Review").closest("button")!);

    expect(onFocusRecord).toHaveBeenCalledWith(11);
    expect(onOpenRecord).not.toHaveBeenCalled();
  });

  it("uses controlled record search and tag filter props", async () => {
    const user = userEvent.setup();
    const onRecordQueryChange = vi.fn();
    const onActiveRecordTagIdChange = vi.fn();

    renderWithProviders(
      <ProjectSidebar
        project={{
          id: 1,
          name: "Alpha Project",
          rootPath: "/tmp/alpha-project",
          isArchived: false,
        }}
        records={[
          {
            id: 11,
            title: "Kickoff Review",
            typeLabel: "会议记录",
            contentMarkdown: "记录内容",
            tags: [{ id: 7, label: "预算", colorKey: "amber" as const }],
            updatedAt: "2026-04-06T08:00:00.000Z",
          },
        ]}
        documents={[]}
        activeRecordId={null}
        recordQuery="kick"
        onRecordQueryChange={onRecordQueryChange}
        activeRecordTagId={7}
        onActiveRecordTagIdChange={onActiveRecordTagIdChange}
        onOpenProject={vi.fn()}
        onOpenRecord={vi.fn()}
        onCreateRecord={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("搜索记录")).toHaveValue("kick");

    await user.type(screen.getByLabelText("搜索记录"), "off");
    expect(onRecordQueryChange).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "预算" }));
    expect(onActiveRecordTagIdChange).toHaveBeenCalledWith(null);
  });

  it("renames a record from the context menu", async () => {
    const user = userEvent.setup();
    const onRenameRecord = vi.fn();

    renderWithProviders(
      <ProjectSidebar
        project={{
          id: 1,
          name: "Alpha Project",
          rootPath: "/tmp/alpha-project",
          isArchived: false,
        }}
        records={[
          {
            id: 11,
            projectId: 1,
            title: "Kickoff Review",
            typeLabel: "会议记录",
            contentMarkdown: "记录内容",
            contentHtml: "<p>记录内容</p>",
            tags: [],
            updatedAt: "2026-04-06T08:00:00.000Z",
          },
        ]}
        documents={[]}
        activeRecordId={null}
        onOpenProject={vi.fn()}
        onOpenRecord={vi.fn()}
        onCreateRecord={vi.fn()}
        onRenameRecord={onRenameRecord}
        onOpenDocument={vi.fn()}
      />,
    );

    fireEvent.contextMenu(screen.getByText("Kickoff Review"));
    await user.click(screen.getByRole("menuitem", { name: /重命名/ }));
    const input = screen.getByDisplayValue("Kickoff Review");
    await user.clear(input);
    await user.type(input, "Renamed Review{Enter}");

    expect(onRenameRecord).toHaveBeenCalledWith(
      expect.objectContaining({ id: 11 }),
      "Renamed Review",
    );
  });

  it("deletes a record from the context menu", async () => {
    const user = userEvent.setup();
    const onDeleteRecord = vi.fn();

    renderWithProviders(
      <ProjectSidebar
        project={{
          id: 1,
          name: "Alpha Project",
          rootPath: "/tmp/alpha-project",
          isArchived: false,
        }}
        records={[
          {
            id: 11,
            title: "Kickoff Review",
            typeLabel: "会议记录",
            contentMarkdown: "记录内容",
            tags: [],
            updatedAt: "2026-04-06T08:00:00.000Z",
          },
        ]}
        documents={[]}
        activeRecordId={null}
        onOpenProject={vi.fn()}
        onOpenRecord={vi.fn()}
        onCreateRecord={vi.fn()}
        onDeleteRecord={onDeleteRecord}
        onOpenDocument={vi.fn()}
      />,
    );

    const row = screen.getByRole("button", { name: /Kickoff Review/ });
    row.focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(screen.getByRole("menu", { name: "记录操作" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(row).toHaveFocus();
    fireEvent.contextMenu(screen.getByText("Kickoff Review"));
    await user.click(screen.getByRole("menuitem", { name: "删除记录" }));

    expect(onDeleteRecord).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }));
  });

  it("sorts by modification and supports pinning without rename or delete callbacks", () => {
  renderWithProviders(<ProjectSidebar project={{ id: 1, name: "Alpha", rootPath: "/tmp/alpha", isArchived: false }} records={[
    { id: 1, title: "Older", typeLabel: "记录", contentMarkdown: "", tags: [], updatedAt: "2026-04-01" },
    { id: 2, title: "Newer", typeLabel: "记录", contentMarkdown: "", tags: [], updatedAt: "2026-04-02" },
  ]} documents={[]} onOpenProject={vi.fn()} onOpenRecord={vi.fn()} onCreateRecord={vi.fn()} onOpenDocument={vi.fn()} />);
  const titles = () => within(screen.getByRole("region", { name: "侧栏记录列表" })).getAllByRole("button").map(button => button.textContent);
  expect(titles()).toEqual(["Newer", "Older"]);
  fireEvent.contextMenu(screen.getByText("Older"));
  fireEvent.click(screen.getByRole("menuitem", { name: "置顶" }));
  expect(titles()).toEqual(["Older", "Newer"]);
  expect(screen.getByLabelText("已置顶")).toBeInTheDocument();
  fireEvent.contextMenu(screen.getByText("Older"));
  fireEvent.click(screen.getByRole("menuitem", { name: "取消置顶" }));
  expect(titles()).toEqual(["Newer", "Older"]);
});
});
