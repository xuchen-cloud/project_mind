import { useLayoutMode } from "../../state/layout-mode";
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: async () => ({ workspaceId: "fixture-workspace", generation: "open-1" }) } }));
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, type Ref } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useListPinsStore } from "../../state/list-pins-store";
import { createUiStoreState, useUiStore } from "../../state/ui-store";
import { projectMindApi } from "../../services/projectMindApi";
import type { ProjectPageData } from "../../lib/types";
import { queryKeys } from "../../lib/queryKeys";

import { ProjectOverviewPage } from "./ProjectOverviewPage";

const scrollIntoViewMock = vi.fn();
const scrollToMock = vi.fn();
const noteImageAssetMocks = vi.hoisted(() => ({
  externalizeEmbeddedImageDataUrls: vi.fn(async (value) => value),
  richEditorProps: [] as Array<{ readOnly?: boolean }>,
  richTextViewerProps: [] as Array<{
    html?: string;
    deferUntilVisible?: boolean;
    active?: boolean;
    eagerManagedImages?: boolean;
  }>,
}));

vi.mock("../../services/projectMindApi", () => ({
  projectMindApi: {
    projectsList: vi.fn(async () => [
      {
        id: 1,
        name: "Alpha Project",
        rootPath: "/tmp/alpha-project",
        isArchived: false,
        kind: "normal",
        quickNote: "",
        quickNoteMarkdown: "",
        quickNoteHtml: "",
        status: "active",
      },
    ]),
    projectPageGet: vi.fn(async () => ({
      project: {
        id: 1,
        name: "Alpha Project",
        rootPath: "/tmp/alpha-project",
        isArchived: false,
        kind: "normal",
        quickNote: "",
        quickNoteMarkdown: "",
        quickNoteHtml: "",
        status: "active",
      },
      records: [
        {
          id: 7,
          projectId: 1,
          title: "目标记录",
          contentMarkdown: "命中记录内容",
          contentHtml: "<p>命中记录内容</p>",
          createdAt: "2026-04-06T08:00:00.000Z",
          updatedAt: "2026-04-06T09:00:00.000Z",
          tags: [{ id: 3, label: "预算", colorKey: "amber" }],
        },
      ],
      unfinishedTodos: [],
      finishedTodos: [],
      documents: [],
    })),
    projectTagSettingsGet: vi.fn(async () => ({
      tags: [{ id: 3, label: "预算", colorKey: "amber" }],
    })),
    projectTagUpsert: vi.fn(async ({ label }: { label: string }) => ({
      id: 9,
      label,
      colorKey: "blue",
    })),
    projectRecordUpsert: vi.fn(async (input) => ({
      id: input.noteId ?? 99,
      projectId: input.projectId,
      title: input.title ?? null,
      contentMarkdown: input.markdown,
      contentHtml: input.html,
      tags: [],
      createdAt: "2026-04-06T08:00:00.000Z",
      updatedAt: "2026-04-06T09:00:00.000Z",
    })),
    projectRecordDelete: vi.fn(async () => undefined),
    aiSettingsGet: vi.fn(async () => null),
  },
}));

vi.mock("../../services/desktopApi", () => ({
  desktopApi: {
    openFolder: vi.fn(async () => undefined),
    pickFiles: vi.fn(async () => []),
  },
}));

vi.mock("../../hooks/useInternalReferenceNavigation", () => ({
  useInternalReferenceNavigation: () => vi.fn(),
}));

vi.mock("../../hooks/useContactMentionNavigation", () => ({
  useContactMentionNavigation: () => vi.fn(),
}));

vi.mock("../../hooks/useContactMentionOptions", () => ({
  useContactMentionOptions: () => [],
}));

vi.mock("../../hooks/useProjectMutations", () => ({
  useProjectMutations: () => ({
    projectUpdateMutation: { mutateAsync: vi.fn(async () => undefined) },
  }),
}));

vi.mock("../../hooks/useUtilityHooks", async () => {
  const actual = await vi.importActual<typeof import("../../hooks/useUtilityHooks")>(
    "../../hooks/useUtilityHooks",
  );
  return {
    ...actual,
  };
});

vi.mock("../rich-editor/noteImageAssets", () => ({
  buildProjectNoteImageAssetHandlers: () => ({
    insertImage: vi.fn(),
    insertPastedImage: vi.fn(),
  }),
  externalizeEmbeddedImageDataUrls: noteImageAssetMocks.externalizeEmbeddedImageDataUrls,
}));

vi.mock("../rich-editor", () => ({
  getRenderableRichTextHtml: ({ html, markdown }: { html?: string; markdown?: string }) =>
    html ?? (markdown ? `<p>${markdown}</p>` : ""),
  normalizeRichEditorValue: (value: { html: string; text: string; markdown: string }) => value,
  RichTextViewer: (props: {
    html?: string;
    deferUntilVisible?: boolean;
    active?: boolean;
    eagerManagedImages?: boolean;
  }) => {
    noteImageAssetMocks.richTextViewerProps.push(props);
    return <div>{props.html}</div>;
  },
  RichEditor: (props: {
    html?: string;
    readOnly?: boolean;
    placeholder?: string;
    controllerRef?: {
      current: {
        getValue: () => { html: string; text: string; markdown: string };
        focus: () => void;
        save: () => Promise<unknown>;
      } | null;
    };
  }) => {
    noteImageAssetMocks.richEditorProps.push({ readOnly: props.readOnly });
    const { html, readOnly, placeholder, controllerRef } = props;
    return readOnly ? (
      <div>{html}</div>
    ) : (
      <MockRichEditor html={html} placeholder={placeholder} controllerRef={controllerRef} />
    );
  },
}));

function MockRichEditor({
  html,
  placeholder,
  controllerRef,
}: {
  html?: string;
  placeholder?: string;
  controllerRef?: {
    current: {
      getValue: () => { html: string; text: string; markdown: string };
      focus: () => void;
      save: () => Promise<unknown>;
    } | null;
  };
}) {
  const valueRef = useRef(html ?? "");

  useEffect(() => {
    if (!controllerRef) {
      return;
    }

    controllerRef.current = {
      getValue: () => ({
        html: valueRef.current,
        text: valueRef.current.replace(/<[^>]+>/gu, ""),
        markdown: valueRef.current.replace(/<[^>]+>/gu, ""),
      }),
      focus: vi.fn(),
      save: vi.fn(async () => undefined),
    };

    return () => {
      controllerRef.current = null;
    };
  }, [controllerRef]);

  return (
    <textarea
      aria-label={placeholder ?? "rich-editor"}
      className="rich-editor__surface"
      defaultValue={html ?? ""}
      onChange={(event) => {
        valueRef.current = event.currentTarget.value;
      }}
    />
  );
}

vi.mock("../document/DocumentImportTagDialog", () => ({
  DocumentImportTagDialog: () => null,
}));

vi.mock("../tags/EntityTagEditor", () => ({
  EntityTagEditor: ({ inputRef }: { inputRef?: Ref<HTMLInputElement> }) => (
    <input ref={inputRef} aria-label="项目记录标签输入" placeholder="#标签" />
  ),
}));

vi.mock("../../hooks/useDocumentImportFlow", () => ({
  useDocumentImportFlow: () => ({
    projectTags: [],
    pendingImportPaths: null,
    pendingImportTagIds: [],
    requestImportPaths: vi.fn(async () => undefined),
    togglePendingImportTag: vi.fn(),
    closeImportTagDialog: vi.fn(),
    confirmImportTagDialog: vi.fn(async () => undefined),
    manageImportTags: vi.fn(),
  }),
}));

describe("ProjectOverviewPage", () => {
  beforeEach(() => {
    useLayoutMode.setState({ mode: "classic" });
    useUiStore.setState(createUiStoreState());
    useListPinsStore.setState({ pins: {} });
    noteImageAssetMocks.externalizeEmbeddedImageDataUrls.mockClear();
    noteImageAssetMocks.richEditorProps.length = 0;
    noteImageAssetMocks.richTextViewerProps.length = 0;
    scrollIntoViewMock.mockReset();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoViewMock,
    });
    scrollToMock.mockReset();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: scrollToMock,
    });
  });

  it("preserves the quick-note editor node and draft when collapsing and switching layouts", async () => {
    useLayoutMode.setState({ mode: "modern" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = projectPageWithTaglessRecord();
    queryClient.setQueryData(queryKeys.projects.all, [page.project]);
    queryClient.setQueryData(queryKeys.projectPage(1), page);
    queryClient.setQueryData(queryKeys.projectTags.project(1), { tags: [] });
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={["/projects/1"]}>
      <Routes><Route path="/projects/:projectId" element={<ProjectOverviewPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    const history = screen.getByTestId("project-overview-body-history");
    expect(history).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "查看全部" }));
    expect(history).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "速记" }));
    const editor = screen.getByRole("textbox", { name: "记下一个想法，或粘贴需要整理的内容…" });
    fireEvent.change(editor, { target: { value: "保留草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "收起速记" }));
    expect(editor).not.toBeVisible();
    act(() => useLayoutMode.setState({ mode: "classic" }));
    expect(screen.getByRole("textbox", { name: "记下一个想法，或粘贴需要整理的内容…" })).toBe(editor);
    expect(editor).toHaveValue("保留草稿");
  });

  it("shares main project card pins with the scoped preferences and restores order on unpin", async () => {
    const page = projectPageWithTaglessRecord();
    page.records.push({ ...page.records[0], id: 9, title: "较新记录", updatedAt: "2026-04-07T09:00:00.000Z" });
    vi.mocked(projectMindApi.projectPageGet).mockResolvedValueOnce(page);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={["/projects/1"]}>
      <Routes><Route path="/projects/:projectId" element={<ProjectOverviewPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    await screen.findByText("无标签记录");
    const order = () => [...document.querySelectorAll("article[id^='record-']")].map(item => item.id);
    expect(order()).toEqual(["record-9", "record-8"]);
    fireEvent.contextMenu(document.getElementById("record-8")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "置顶" }));
    await waitFor(() => expect(order()).toEqual(["record-8", "record-9"]));
    expect(within(document.getElementById("record-8")!).getByLabelText("已置顶")).toBeVisible();
    fireEvent.contextMenu(document.getElementById("record-8")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "取消置顶" }));
    await waitFor(() => expect(order()).toEqual(["record-9", "record-8"]));
  });

  it("uses a static overview skeleton only for a cold project entry", async () => {
    vi.useFakeTimers();
    let resolvePage!: (value: ProjectPageData) => void;
    vi.mocked(projectMindApi.projectPageGet).mockImplementationOnce(
      () => new Promise((resolve) => { resolvePage = resolve; }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1"]}>
          <Routes><Route path="/projects/:projectId" element={<ProjectOverviewPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("status", { name: "正在加载项目页" })).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(119));
    expect(screen.queryByRole("status", { name: "正在加载项目页" })).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole("status", { name: "正在加载项目页" })).toHaveAttribute("data-variant", "overview");
    expect(document.querySelector(".animate-spin, .spin")).toBeNull();

    vi.useRealTimers();
    await act(async () => resolvePage(projectPageWithTaglessRecord()));
    const page = await screen.findByTestId("project-overview-focus-page");
    expect(screen.queryByRole("status", { name: "正在加载项目页" })).not.toBeInTheDocument();
    expect(page.closest(".page-cold-entry")).toHaveAttribute("data-cold-entry", "true");
  });

  it("does not replay cold entry when a cached resident project is hidden and restored", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projects.all, [projectPageWithTaglessRecord().project]);
    queryClient.setQueryData(queryKeys.projectPage(1), projectPageWithTaglessRecord());
    const page = (visible: boolean) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1"]}>
          <Routes><Route path="/projects/:projectId" element={<ProjectOverviewPage visible={visible} />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(page(true));
    expect((await screen.findByTestId("project-overview-focus-page")).closest(".page-cold-entry")).not.toHaveAttribute("data-cold-entry");

    view.rerender(page(false));
    view.rerender(page(true));
    expect(screen.queryByRole("status", { name: "正在加载项目页" })).not.toBeInTheDocument();
    expect(screen.getByTestId("project-overview-focus-page").closest(".page-cold-entry")).not.toHaveAttribute("data-cold-entry");
  });

  it("shows QuickNote and Project Records together", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1"]}>
          <Routes><Route path="/projects/:projectId" element={<ProjectOverviewPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByLabelText("QuickNote")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "待办", exact: true })).not.toBeInTheDocument();

    expect(await screen.findByText("目标记录")).toBeInTheDocument();
  });

  it("does not expose the internal Project status beside the title", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectOverviewPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("textbox", { name: "项目名称" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "项目状态" })).not.toBeInTheDocument();
    expect(screen.queryByText("active")).not.toBeInTheDocument();
  });

  it("switches to history and focuses the matching record from focus query", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1?focus=record-7"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectOverviewPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByLabelText("QuickNote")).toBeInTheDocument();

    await waitFor(() => {
      expect(scrollToMock).toHaveBeenCalled();
    });

    const record = document.getElementById("record-7");
    expect(record).toBeInTheDocument();
    expect(record).toHaveClass("scroll-mt-6");
    expect(record).toHaveClass("is-focused");
    expect(screen.getByText("目标记录")).toBeInTheDocument();
  });

  it("focuses and selects the project name when opened in rename mode", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1?renameProject=1"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectOverviewPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const nameInput = await screen.findByRole("textbox", { name: "项目名称" });

    await waitFor(() => {
      expect(nameInput).toHaveFocus();
    });
    expect(nameInput).toHaveValue("Alpha Project");
  });

  it("does not autofocus controls while the resident Project shell is Warm", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    const projectPage = projectPageWithTaglessRecord();
    queryClient.setQueryData(queryKeys.projects.all, [projectPage.project]);
    queryClient.setQueryData(queryKeys.projectPage(1), projectPage);
    queryClient.setQueryData(queryKeys.projectTags.project(1), { tags: [] });
    document.body.focus();

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1?renameProject=1"]}>
          <Routes>
            <Route
              path="/projects/:projectId"
              element={<ProjectOverviewPage visible={false} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const nameInput = screen.getByRole("textbox", { name: "项目名称" });
    await Promise.resolve();
    expect(nameInput).not.toHaveFocus();
  });

  it("makes every Overview editor read-only while the resident Project shell is Warm", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    const projectPage = projectPageWithTaglessRecord();
    queryClient.setQueryData(queryKeys.projects.all, [projectPage.project]);
    queryClient.setQueryData(queryKeys.projectPage(1), projectPage);
    queryClient.setQueryData(queryKeys.projectTags.project(1), { tags: [] });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1?view=record&compose=record"]}>
          <Routes>
            <Route
              path="/projects/:projectId"
              element={<ProjectOverviewPage visible={false} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(noteImageAssetMocks.richEditorProps.length).toBeGreaterThanOrEqual(2);
    expect(noteImageAssetMocks.richEditorProps.every(({ readOnly }) => readOnly)).toBe(true);
  });

  it("keeps the record context menu available after opening the record view", async () => {
    const { projectMindApi } = await import("../../services/projectMindApi");
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1?view=record&recordTag=3"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectOverviewPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const record = await screen.findByRole("button", { name: /目标记录/ });
    fireEvent.contextMenu(record, { clientX: 64, clientY: 96 });
    fireEvent.click(screen.getByRole("menuitem", { name: "删除记录" }));

    await waitFor(() => {
      expect(projectMindApi.projectRecordDelete).toHaveBeenCalledWith({ noteId: 7 });
    });
  });

  it("shows a plain summary without mounting a full record viewer", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1?view=record"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectOverviewPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: /目标记录/ });

    expect(screen.getByText("命中记录内容")).toBeInTheDocument();
    expect(screen.queryByLabelText(/写记录/)).not.toBeInTheDocument();
  });

  it("opens a compact project record in Focus on a single click", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={["/projects/1"]}><Routes>
      <Route path="/projects/:projectId" element={<ProjectOverviewPage />} />
      <Route path="/projects/:projectId/records/:noteId" element={<p>Record Focus</p>} />
    </Routes></MemoryRouter></QueryClientProvider>);
    const card = await screen.findByRole("button", { name: /目标记录/ });
    expect(screen.queryByRole("button", { name: "展开全部" })).not.toBeInTheDocument();
    fireEvent.click(card);
    expect(await screen.findByText("Record Focus")).toBeInTheDocument();
  });

  it("does not reserve an empty tag row when a project record has no tags", async () => {
    const { projectMindApi } = await import("../../services/projectMindApi");
    vi.mocked(projectMindApi.projectPageGet).mockResolvedValueOnce(projectPageWithTaglessRecord());
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1?view=record"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectOverviewPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: /无标签记录/ });

    expect(screen.queryByRole("button", { name: "添加标签" })).not.toBeInTheDocument();
    expect(
      document.querySelector("#record-8 .project-history-record__tag-row"),
    ).not.toBeInTheDocument();
  });




});

function mockCollapsibleScrollHeight(getHeight: (element: HTMLElement) => number) {
  return vi
    .spyOn(HTMLElement.prototype, "scrollHeight", "get")
    .mockImplementation(function getScrollHeight(this: HTMLElement) {
      if (this.classList.contains("project-history-record__collapsible")) {
        return getHeight(this);
      }

      return 0;
    });
}

function projectPageWithTaglessRecord() {
  return {
    project: {
      id: 1,
      name: "Alpha Project",
      rootPath: "/tmp/alpha-project",
      isArchived: false,
      kind: "normal" as const,
      quickNote: "",
      quickNoteMarkdown: "",
      quickNoteHtml: "",
      status: "active",
    },
    records: [
      {
        id: 8,
        projectId: 1,
        title: "无标签记录",
        contentMarkdown: "没有标签的内容",
        contentHtml: "<p>没有标签的内容</p>",
        createdAt: "2026-04-06T08:00:00.000Z",
        updatedAt: "2026-04-06T09:00:00.000Z",
        tags: [],
      },
    ],
    unfinishedTodos: [],
    finishedTodos: [],
    documents: [],
  };
}
