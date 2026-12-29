import { useLayoutMode } from "../../state/layout-mode";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUiStoreState, useUiStore } from "../../state/ui-store";
import { useAgentPanelStore } from "../../state/agent-panel-store";
import { queryKeys } from "../../lib/queryKeys";

const apiMocks = vi.hoisted(() => ({
  projectsList: vi.fn(),
  workspacePageGet: vi.fn(),
  workspaceStatusGet: vi.fn(),
  projectTagSettingsGet: vi.fn(),
  projectTagUpsert: vi.fn(),
  aiSettingsGet: vi.fn(),
  projectPageGet: vi.fn(),
  todoCreate: vi.fn(),
  todoUpdateContent: vi.fn(),
  todoUpdateTags: vi.fn(),
  todoUpdatePriority: vi.fn(),
  todoUpdateStatus: vi.fn(),
  todoAddProgress: vi.fn(),
  todoUpdateProgress: vi.fn(),
  todoDeleteProgress: vi.fn(),
  todoDelete: vi.fn(),
}));

const projectMutationMocks = vi.hoisted(() => ({
  archiveMutate: vi.fn(),
  createProjectMutateAsync: vi.fn(async () => undefined),
  deleteProjectMutate: vi.fn(),
}));

const workspaceRecordMutationMocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
}));
const recordCreationMocks = vi.hoisted(() => ({ bindingGet: vi.fn(async () => ({ workspaceId: "fixture-workspace", generation: "open-1" })), create: vi.fn(async () => ({ record: { id: 99 } })) }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: recordCreationMocks }));

vi.mock("../../services/projectMindApi", () => ({
  projectMindApi: apiMocks,
}));

vi.mock("../../hooks/useWorkspaceQuickNoteMutations", () => ({
  useWorkspaceQuickNoteMutations: () => ({
    workspaceQuickNoteMutation: { mutateAsync: vi.fn(), isPending: false },
  }),
}));

vi.mock("../../hooks/useWorkspaceRecordMutations", () => ({
  useWorkspaceRecordMutations: () => ({
    workspaceRecordMutation: {
      mutateAsync: workspaceRecordMutationMocks.mutateAsync,
      isPending: false,
    },
    workspaceRecordDeleteMutation: { mutateAsync: vi.fn(), isPending: false },
  }),
}));

vi.mock("../../hooks/useProjectMutations", () => ({
  useProjectMutations: () => ({
    createProjectMutation: {
      isPending: false,
      mutateAsync: projectMutationMocks.createProjectMutateAsync,
    },
    archiveMutation: { mutate: projectMutationMocks.archiveMutate },
    deleteProjectMutation: { mutate: projectMutationMocks.deleteProjectMutate },
  }),
}));

vi.mock("../../state/feedback-store", () => ({
  useFeedbackStore: () => ({
    pushToast: vi.fn(),
    setStatus: vi.fn(),
  }),
}));

const desktopApiMocks = vi.hoisted(() => ({
  openProjectWindow: vi.fn(async () => undefined),
  focusProjectWindow: vi.fn(async () => false),
  openFolder: vi.fn(async () => undefined),
}));

vi.mock("../../services/desktopApi", () => ({
  desktopApi: {
    openProjectWindow: desktopApiMocks.openProjectWindow,
    focusProjectWindow: desktopApiMocks.focusProjectWindow,
    openFolder: desktopApiMocks.openFolder,
  },
}));

import { WorkspacePage } from "./WorkspacePage";
import { WorkspaceTodoRail } from "../layout/WorkspaceTodoRail";

function LocationDisplay() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate("/workspace?view=overview&hub=projects")}>
        项目首页入口
      </button>
      <div data-testid="location-display">{`${location.pathname}${location.search}`}</div>
    </>
  );
}

function renderPage(initialEntries: string[] = ["/"], withTodoRail = false) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(queryKeys.workspaceStatus, { currentWorkspace: { rootPath: "/tmp/workspace" } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <WorkspacePage />
        {withTodoRail ? <WorkspaceTodoRail projectId={null} /> : null}
        <LocationDisplay />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("WorkspacePage", () => {
  it("returns to the project hub repeatedly without remounting the workspace editor", async () => {
    useLayoutMode.getState().choose("modern");
    renderPage(["/workspace?view=overview&hub=projects"]);
    await screen.findByRole("main", { name: "工作区首页" });
    const editor = screen.getByTestId("workspace-overview-focus-page");
    fireEvent.click(screen.getByRole("button", { name: "工作区记录" }));
    expect(editor).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "项目首页入口" }));
    await waitFor(() =>
      expect(screen.getByRole("main", { name: "工作区首页" })).toBeVisible(),
    );
    expect(screen.getByTestId("workspace-overview-focus-page")).toBe(editor);
    fireEvent.click(screen.getByRole("button", { name: "工作区记录" }));
    fireEvent.click(screen.getByRole("button", { name: "项目首页入口" }));
    await waitFor(() => expect(editor).not.toBeVisible());
    act(() => useLayoutMode.getState().choose("classic"));
    expect(editor).toBeVisible();
    expect(screen.getByTestId("workspace-overview-focus-page")).toBe(editor);
  });
  beforeEach(() => {
    window.localStorage.clear();
    useLayoutMode.getState().choose("classic");
    useAgentPanelStore.getState().clearWorkspace();
    apiMocks.projectsList.mockReset();
    apiMocks.workspacePageGet.mockReset();
    apiMocks.workspaceStatusGet.mockReset();
    apiMocks.projectTagSettingsGet.mockReset();
    apiMocks.projectTagUpsert.mockReset();
    apiMocks.aiSettingsGet.mockReset();
    apiMocks.todoCreate.mockReset();
    apiMocks.projectsList.mockResolvedValue([]);
    apiMocks.workspacePageGet.mockResolvedValue({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValue({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValue({ tags: [] });
    apiMocks.projectTagUpsert.mockResolvedValue({
      id: 41,
      label: "跨项目",
      colorKey: "teal",
      usageCount: 0,
      createdAt: "2026-07-30T08:00:00.000Z",
      updatedAt: "2026-07-30T08:00:00.000Z",
    });
    apiMocks.aiSettingsGet.mockResolvedValue(null);
    apiMocks.todoCreate.mockImplementation(async (input) => ({
      id: 500,
      scope: input.scope,
      projectId: input.projectId ?? null,
      content: input.content,
      status: "unfinished",
      priority: input.priority,
      dueDate: input.dueDate ?? null,
      tags: [],
      createdAt: "2026-08-06T00:00:00.000Z",
      updatedAt: "2026-08-06T00:00:00.000Z",
      progresses: [],
    }));
    desktopApiMocks.openProjectWindow.mockClear();
    desktopApiMocks.focusProjectWindow.mockClear();
    desktopApiMocks.openFolder.mockClear();
    projectMutationMocks.archiveMutate.mockClear();
    projectMutationMocks.createProjectMutateAsync.mockClear();
    projectMutationMocks.deleteProjectMutate.mockClear();
    workspaceRecordMutationMocks.mutateAsync.mockReset();
    workspaceRecordMutationMocks.mutateAsync.mockResolvedValue({
      id: 99,
      title: null,
      contentMarkdown: "",
      contentHtml: "<p></p>",
      tags: [],
      createdAt: "2026-04-06T08:00:00.000Z",
      updatedAt: "2026-04-06T08:00:00.000Z",
    });
    useUiStore.setState(createUiStoreState());
  });

  it("opens the assistant directly on the Workspace page", async () => {
    renderPage();
    const launcher = await screen.findByRole("button", { name: "助手" });
    expect(launcher).toBeEnabled();
    await userEvent.click(launcher);
    expect(useAgentPanelStore.getState().binding?.scope).toEqual({ kind: "workspace" });
  });

  it("uses a static overview skeleton only for a cold workspace entry", async () => {
    vi.useFakeTimers();
    let resolveWorkspace!: (value: {
      quickNote: null;
      records: never[];
      unfinishedTodos: never[];
      finishedTodos: never[];
    }) => void;
    apiMocks.workspacePageGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWorkspace = resolve;
        }),
    );
    renderPage();

    expect(screen.queryByRole("status", { name: "正在加载工作区" })).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(119));
    expect(screen.queryByRole("status", { name: "正在加载工作区" })).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole("status", { name: "正在加载工作区" })).toHaveAttribute("data-variant", "overview");
    expect(document.querySelector(".animate-spin, .spin")).toBeNull();

    vi.useRealTimers();
    await act(async () =>
      resolveWorkspace({
        quickNote: null,
        records: [],
        unfinishedTodos: [],
        finishedTodos: [],
      }),
    );
    const page = await screen.findByTestId("workspace-overview-focus-page");
    expect(page.closest(".page-cold-entry")).toHaveAttribute("data-cold-entry", "true");
  });

  it("does not replay cold entry when a cached resident workspace is hidden and restored", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.workspacePage, {
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    queryClient.setQueryData(queryKeys.workspaceStatus, {
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    const page = (visible: boolean) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <WorkspacePage visible={visible} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(page(true));
    expect(
      (await screen.findByTestId("workspace-overview-focus-page")).closest(".page-cold-entry"),
    ).not.toHaveAttribute("data-cold-entry");
    view.rerender(page(false));
    view.rerender(page(true));
    expect(screen.queryByRole("status", { name: "正在加载工作区" })).not.toBeInTheDocument();
    expect(screen.getByTestId("workspace-overview-focus-page").closest(".page-cold-entry")).not.toHaveAttribute(
      "data-cold-entry",
    );
  });

  it("shows QuickNote and Workspace Records together", async () => {
    const user = userEvent.setup();
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [
        {
          id: 41,
          title: "Workspace history record",
          contentMarkdown: "Hidden history content",
          contentHtml: "<p>Hidden history content</p>",
          defaultCodeLanguage: null,
          tags: [],
          createdAt: "2026-08-24T00:00:00.000Z",
          updatedAt: "2026-08-24T00:00:00.000Z",
        },
      ],
      unfinishedTodos: [],
      finishedTodos: [],
    });

    renderPage();

    expect(await screen.findByLabelText("QuickNote")).toBeInTheDocument();

    expect(within(await screen.findByTestId("workspace-page-body-record")).getByText("Workspace history record")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "记录", exact: true }));
    expect(within(screen.getByRole("region", { name: "工作区记录列表" })).getByRole("button", { name: "Workspace history record" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "待办", exact: true })).not.toBeInTheDocument();
  });

  it("shows the overview page content", async () => {
    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 1,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 1,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage(["/"], true);

    expect(await screen.findByLabelText("工作区导航侧边栏")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "待办", exact: true })).toBeInTheDocument();
    expect(screen.getByLabelText("QuickNote")).toBeInTheDocument();
  });

  it("keeps Workspace usable without AI modules", async () => {
    apiMocks.projectsList.mockResolvedValueOnce([]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage(["/"], true);

    expect(await screen.findByLabelText("工作区导航侧边栏")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "待办", exact: true })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("AI")).not.toBeInTheDocument();
    });
  });

  it("always opens Todo in Workspace View regardless of the Project-page preference", async () => {
    useUiStore.setState({ projectTodoViewMode: "current-project" });
    apiMocks.workspacePageGet.mockResolvedValue({
      quickNote: null, records: [], finishedTodos: [],
      unfinishedTodos: [{
        id: 71, scope: "workspace", projectId: null, content: "工作区独立待办",
        status: "unfinished", priority: "not_urgent_important", progresses: [], tags: [],
        createdAt: "2026-04-06T08:00:00.000Z", updatedAt: "2026-04-06T08:00:00.000Z",
      }],
    });
    renderPage(["/"], true);

    await screen.findByRole("heading", { name: "待办", exact: true });
    expect(await screen.findByText("工作区独立待办")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "待办范围" })).not.toBeInTheDocument();
  });

  it("creates a tagged Workspace Todo when the Workspace has no Projects", async () => {
    const user = userEvent.setup();

    renderPage(["/"], true);

    await screen.findByRole("heading", { name: "待办", exact: true });
    await user.click(screen.getByRole("button", { name: "新增代办" }));
    await user.type(screen.getByPlaceholderText("写下要做的事"), "整理复盘 #跨项目");
    await user.click(screen.getByRole("button", { name: "创建" }));

    await waitFor(() => {
      expect(apiMocks.projectTagUpsert).toHaveBeenCalledWith({
        label: "跨项目",
        colorKey: expect.any(String),
      }, { workspaceId: "fixture-workspace", generation: "open-1" });
      expect(apiMocks.todoCreate).toHaveBeenCalledWith({
        scope: "workspace",
        projectId: null,
        content: "整理复盘",
        priority: "not_urgent_important",
        dueDate: undefined,
        tagIds: [41],
      }, { workspaceId: "fixture-workspace", generation: "open-1" });
    });
  });

  it("creates a Project Todo only after the user explicitly selects its Project", async () => {
    const user = userEvent.setup();
    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 7,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 0,
      },
    ]);
    apiMocks.projectTagSettingsGet.mockImplementation(async (input = {}) => ({
      tags:
        "projectId" in input
          ? [
              {
                id: 71,
                label: "同名",
                colorKey: "teal",
                usageCount: 0,
                createdAt: "",
                updatedAt: "",
              },
            ]
          : [
              {
                id: 41,
                label: "同名",
                colorKey: "blue",
                usageCount: 0,
                createdAt: "",
                updatedAt: "",
              },
            ],
    }));

    renderPage(["/"], true);

    await screen.findByRole("heading", { name: "待办", exact: true });
    await user.click(screen.getByRole("button", { name: "新增代办" }));
    const ownership = screen.getByRole("combobox", { name: "Todo 归属" });
    expect(ownership).toHaveTextContent("Workspace");

    await user.click(ownership);
    await user.type(screen.getByRole("searchbox", { name: "筛选 Todo 归属" }), "Alpha");
    // Select ownership and focus the editor before the next animation frame.
    // A deferred focus return must not steal this newer user focus or input.
    const frames: FrameRequestCallback[] = [];
    const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    try {
      await user.click(screen.getByRole("option", { name: "Alpha" }));
      const composer = screen.getByPlaceholderText("写下要做的事");
      await user.click(composer);
      act(() => frames.splice(0).forEach((callback) => callback(performance.now())));
      expect(composer).toHaveFocus();
    } finally {
      requestFrame.mockRestore();
    }
    await user.type(screen.getByPlaceholderText("写下要做的事"), "推进里程碑 #同名");
    await user.click(screen.getByRole("button", { name: "创建" }));

    await waitFor(() => {
      expect(apiMocks.todoCreate).toHaveBeenCalledWith({
        scope: "project",
        projectId: 7,
        content: "推进里程碑",
        priority: "not_urgent_important",
        dueDate: undefined,
        tagIds: [71],
      }, { workspaceId: "fixture-workspace", generation: "open-1" });
    });
  });

  it("groups Workspace Todos by ownership without repeating source labels on cards", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 1,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 1,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [
        {
          id: 7,
          scope: "workspace",
          projectId: null,
          projectName: null,
          content: "整理跨项目复盘",
          status: "unfinished",
          priority: "not_urgent_important",
          createdAt: "2026-04-06T08:00:00.000Z",
          updatedAt: "2026-04-06T08:00:00.000Z",
          progresses: [],
          tags: [],
        },
        {
          id: 8,
          scope: "project",
          projectId: 1,
          projectName: "Alpha",
          content: "推进 Alpha 发布",
          status: "unfinished",
          priority: "urgent_important",
          createdAt: "2026-04-06T09:00:00.000Z",
          updatedAt: "2026-04-06T09:00:00.000Z",
          progresses: [],
          tags: [],
        },
      ],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage(["/"], true);

    await screen.findByText("整理跨项目复盘");
    expect(screen.getByRole("heading", { name: "工作区", exact: true })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Alpha", exact: true })).toBeInTheDocument();
    const workspaceTodoCard = screen.getByText("整理跨项目复盘").closest("article");
    expect(within(workspaceTodoCard!).queryByText("Workspace")).not.toBeInTheDocument();
    const projectTodoCard = screen.getByText("推进 Alpha 发布").closest("article");
    expect(
      within(projectTodoCard!).queryByRole("button", {
        name: "打开 Project Alpha",
      }),
    ).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "待办排序" }), "priority");
    expect(Array.from(document.querySelectorAll(".todo-list__collection > article")).map((card) => card.id)).toEqual([
      "todo-7",
      "todo-8",
    ]);
    await user.click(within(projectTodoCard!).getByRole("button", { name: "推进 Alpha 发布" }));
    expect(await within(projectTodoCard!).findByRole("combobox", { name: "新增标签" })).toBeInTheDocument();
    expect(apiMocks.projectTagSettingsGet).toHaveBeenCalledWith({
      projectId: 1,
    }, { workspaceId: "fixture-workspace", generation: "open-1" });
  });

  it("opens a project in a new window from the sidebar context menu", async () => {
    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 1,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 1,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });
    useUiStore.setState({
      ...createUiStoreState(),
      projectRecentPaths: {
        1: "/projects/1?focus=record-9",
      },
    });

    renderPage();

    const projectButton = await screen.findByRole("button", { name: /alpha/i });
    fireEvent.contextMenu(projectButton, {
      clientX: 100,
      clientY: 120,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "在新窗口中打开" }));

    expect(desktopApiMocks.openProjectWindow).toHaveBeenCalledWith({
      projectId: 1,
      projectName: "Alpha",
      route: "/projects/1?focus=record-9",
    });
  });

  it("requires dialog confirmation before deleting a project", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 1,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 1,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage();

    const projectButton = await screen.findByRole("button", { name: /alpha/i });
    fireEvent.contextMenu(projectButton, {
      clientX: 100,
      clientY: 120,
    });
    await user.click(await screen.findByRole("menuitem", { name: "删除" }));

    expect(projectMutationMocks.deleteProjectMutate).not.toHaveBeenCalled();

    const dialog = screen.getByRole("dialog", { name: "删除项目" });
    expect(within(dialog).getByText("Alpha")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "删除项目" }));

    expect(projectMutationMocks.deleteProjectMutate).toHaveBeenCalledWith({
      projectId: 1,
    });
  });

  it("closes the matching main-window tab after opening the project in a new window", async () => {
    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 1,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 1,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });
    useUiStore.setState({
      ...createUiStoreState(),
      openProjectIds: [1],
      projectRecentPaths: {
        1: "/projects/1",
      },
    });

    renderPage();

    const projectButton = await screen.findByRole("button", { name: /alpha/i });
    fireEvent.contextMenu(projectButton, {
      clientX: 100,
      clientY: 120,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "在新窗口中打开" }));

    await waitFor(() => {
      expect(useUiStore.getState().openProjectIds).toEqual([]);
    });
  });

  it("focuses an existing detached project window from the sidebar instead of opening in place", async () => {
    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 1,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 1,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });
    desktopApiMocks.focusProjectWindow.mockResolvedValueOnce(true);

    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /alpha/i }));

    expect(desktopApiMocks.focusProjectWindow).toHaveBeenCalledWith(1);
  });

  it("creates a project immediately from the project tab action", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 1,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 1,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage();

    await user.click(await screen.findByRole("button", { name: "新建项目" }));

    expect(projectMutationMocks.createProjectMutateAsync).toHaveBeenCalledWith({
      name: "未命名项目",
      quickNote: "",
      status: "active",
    });
  });

  it("shows the archived project button and opens the archived dialog", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 1,
        name: "Alpha",
        kind: "normal",
        status: "active",
        rootPath: "/tmp/alpha",
        quickNote: "",
        isArchived: false,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 1,
      },
      {
        id: 2,
        name: "Beta Archive",
        kind: "normal",
        status: "paused",
        rootPath: "/tmp/beta",
        quickNote: "",
        isArchived: true,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 2,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage();

    const archiveButton = await screen.findByRole("button", { name: /归档项目/i });
    expect(archiveButton.closest(".home-side__footer")).not.toBeNull();
    await user.click(archiveButton);

    const dialog = await screen.findByRole("dialog", { name: "归档项目" });
    expect(within(dialog).getByText("Beta Archive")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "打开" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "恢复" })).toBeInTheDocument();
  });

  it("opens an archived project in the current window from the dialog", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 2,
        name: "Beta Archive",
        kind: "normal",
        status: "paused",
        rootPath: "/tmp/beta",
        quickNote: "",
        isArchived: true,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 2,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage();

    await user.click(await screen.findByRole("button", { name: /归档项目/i }));
    await user.click(within(await screen.findByRole("dialog", { name: "归档项目" })).getByRole("button", { name: "打开" }));

    expect(desktopApiMocks.focusProjectWindow).toHaveBeenCalledWith(2);
  });

  it("restores an archived project from the dialog", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([
      {
        id: 2,
        name: "Beta Archive",
        kind: "normal",
        status: "paused",
        rootPath: "/tmp/beta",
        quickNote: "",
        isArchived: true,
        createdAt: "",
        updatedAt: "",
        openTodoCount: 2,
      },
    ]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage();

    await user.click(await screen.findByRole("button", { name: /归档项目/i }));
    await user.click(within(await screen.findByRole("dialog", { name: "归档项目" })).getByRole("button", { name: "恢复" }));

    expect(projectMutationMocks.archiveMutate).toHaveBeenCalledWith({
      projectId: 2,
      isArchived: false,
    });
  });

  it("shows an empty state when no archived projects exist", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage();

    await user.click(await screen.findByRole("button", { name: /归档项目/i }));

    expect(within(await screen.findByRole("dialog", { name: "归档项目" })).getByText("暂无归档项目")).toBeInTheDocument();
  });

  it("filters record body from the sidebar search and tag pills", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [
        {
          id: 1,
          title: "预算复盘",
          contentMarkdown: "命中记录内容",
          contentHtml: "<p>命中记录内容</p>",
          createdAt: "2026-04-06T08:00:00.000Z",
          updatedAt: "2026-04-06T09:00:00.000Z",
          tags: [{ id: 3, label: "预算", colorKey: "amber" }],
        },
        {
          id: 2,
          title: "招聘同步",
          contentMarkdown: "另一个结果",
          contentHtml: "<p>另一个结果</p>",
          createdAt: "2026-04-06T10:00:00.000Z",
          updatedAt: "2026-04-06T11:00:00.000Z",
          tags: [{ id: 4, label: "招聘", colorKey: "blue" }],
        },
      ],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({
      tags: [
        { id: 3, label: "预算", colorKey: "amber" },
        { id: 4, label: "招聘", colorKey: "blue" },
      ],
    });

    renderPage(["/?view=record"]);

    const sidebar = await screen.findByLabelText("工作区导航侧边栏");
    const recordPage = screen.getByTestId("workspace-page-body-record");
    await user.click(within(sidebar).getByRole("tab", { name: "记录", exact: true }));
    const sidebarRecords = within(sidebar).getByRole("region", { name: "工作区记录列表" });
    const search = within(sidebar).getByRole("textbox", { name: "搜索工作区记录" });
    expect(within(sidebarRecords).getByRole("button", { name: "招聘同步" })).toBeInTheDocument();
    expect(within(recordPage).getByText("招聘同步")).toBeInTheDocument();

    await user.click(within(sidebar).getByRole("button", { name: /#\s*预算/ }));

    expect(within(recordPage).getByText("预算复盘")).toBeInTheDocument();
    expect(within(recordPage).queryByText("招聘同步")).not.toBeInTheDocument();

    expect(within(sidebarRecords).getByRole("button", { name: "预算复盘" })).toBeInTheDocument();
    expect(within(sidebarRecords).queryByRole("button", { name: "招聘同步" })).not.toBeInTheDocument();

    await user.type(search, "另一个");
    expect(within(sidebarRecords).queryAllByRole("button")).toHaveLength(0);
    expect(within(recordPage).queryByText("预算复盘")).not.toBeInTheDocument();
    expect(within(recordPage).queryByText("招聘同步")).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "命中");
    expect(screen.getByLabelText("搜索记录")).toHaveValue("命中");
    expect(within(sidebarRecords).getByRole("button", { name: "预算复盘" })).toBeInTheDocument();
    expect(within(sidebarRecords).queryByRole("button", { name: "招聘同步" })).not.toBeInTheDocument();

    expect(within(recordPage).getByText("预算复盘")).toBeInTheDocument();
    expect(within(recordPage).queryByText("招聘同步")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByLabelText("搜索记录")).toHaveValue("");
    expect(search).toHaveValue("");
    expect(within(sidebar).getByRole("button", { name: "全部", pressed: true })).toBeInTheDocument();
    expect(within(sidebarRecords).getByRole("button", { name: "预算复盘" })).toBeInTheDocument();
    expect(within(sidebarRecords).getByRole("button", { name: "招聘同步" })).toBeInTheDocument();
    expect(within(recordPage).getByText("招聘同步")).toBeInTheDocument();

  });

  it("opens a workspace record focus page preserving record filters", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [
        {
          id: 7,
          title: "预算复盘",
          contentMarkdown: "命中记录内容",
          contentHtml: "<p>命中记录内容</p>",
          createdAt: "2026-04-06T08:00:00.000Z",
          updatedAt: "2026-04-06T09:00:00.000Z",
          tags: [],
        },
      ],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage(["/?view=record&recordQuery=预算"]);

    const sidebar = await screen.findByLabelText("工作区导航侧边栏");
    await user.click(within(sidebar).getByRole("tab", { name: "记录", exact: true }));
    await user.click(within(sidebar).getByRole("button", { name: "预算复盘" }));

    expect(screen.getByTestId("location-display")).toHaveTextContent("/workspace/records/7?recordQuery=%E9%A2%84%E7%AE%97");

  });

  it("creates a workspace record from the record section and opens its focus page", async () => {
    const user = userEvent.setup();

    apiMocks.projectsList.mockResolvedValueOnce([]);
    apiMocks.workspacePageGet.mockResolvedValueOnce({
      quickNote: null,
      records: [],
      unfinishedTodos: [],
      finishedTodos: [],
    });
    apiMocks.workspaceStatusGet.mockResolvedValueOnce({
      currentWorkspace: {
        rootPath: "/tmp/workspace",
        displayName: "workspace",
      },
      recentWorkspaces: [],
      aiSecretsUnlocked: true,
    });
    apiMocks.projectTagSettingsGet.mockResolvedValueOnce({ tags: [] });

    renderPage(["/?view=record"]);

    const sidebar = await screen.findByLabelText("工作区导航侧边栏");
    await user.click(screen.getByRole("button", { name: "新增记录" }));

    await waitFor(() => expect(recordCreationMocks.create).toHaveBeenCalledWith(expect.any(Object), {
      scope: { kind: "workspace" }, title: null, document: { type: "doc", content: [{ type: "paragraph" }] }, tagIds: [], codeLanguage: null,
    }, expect.any(String)));
    expect(workspaceRecordMutationMocks.mutateAsync).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByTestId("location-display")).toHaveTextContent("/workspace/records/99");
    });
    expect(screen.queryByPlaceholderText("记录标题")).not.toBeInTheDocument();
  });
});
