import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceTopBar, shouldDetachProjectTabRelease } from "./WorkspaceTopBar";

describe("WorkspaceTopBar", () => {
  it.each([
    { leftOpen: false, rightOpen: false },
    { leftOpen: true, rightOpen: false },
    { leftOpen: false, rightOpen: true },
    { leftOpen: true, rightOpen: true },
  ])("keeps both panel controls reachable with left=$leftOpen and right=$rightOpen", async ({ leftOpen, rightOpen }) => {
    const user = userEvent.setup();
    const toggleLeft = vi.fn();
    const toggleRight = vi.fn();
    const props = {
      homePanels: { leftWidth: 280, rightWidth: 340, workspaceName: "Workspace", leftOpen, rightOpen, toggleLeft, toggleRight },
      projects: [],
      activeProjectId: null,
      workspaceActive: true,
      searchInput: "",
      onSearchInput: vi.fn(),
      searchResults: [],
      searching: false,
      onOpenProject: vi.fn(),
      onOpenWorkspace: vi.fn(),
      onSwitchWorkspace: vi.fn(),
      onOpenSettings: vi.fn(),
      onSearchSelect: vi.fn(),
    };
    const { rerender } = render(<WorkspaceTopBar {...props} />);
    const left = screen.getByRole("button", { name: "切换左侧栏" });
    const right = screen.getByRole("button", { name: "切换右侧栏" });
    expect(left).toHaveAttribute("aria-expanded", String(leftOpen));
    expect(right).toHaveAttribute("aria-expanded", String(rightOpen));
    expect(left.closest("header")).toBe(screen.getByRole("tablist").closest("header"));
    const home = screen.getByRole("tab", { name: "我的工作区" });
    expect(home).toHaveTextContent("");
    expect(home.querySelector("span")).toBeNull();
    expect(home.querySelector("svg")).toHaveClass("lucide-folder-kanban");
    expect(screen.queryByRole("button", { name: "切换 Workspace" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "设置", exact: true })).not.toBeInTheDocument();

    await user.click(left);
    expect(toggleLeft).toHaveBeenCalledTimes(1);
    rerender(<WorkspaceTopBar {...props} homePanels={{ ...props.homePanels, leftOpen: !leftOpen }} />);
    expect(screen.getByRole("button", { name: "切换左侧栏" })).toBe(left);
    expect(left).toHaveFocus();
    expect(left).toHaveAttribute("aria-expanded", String(!leftOpen));
    expect(home.querySelector("span")).toBeNull();

    await user.click(right);
    expect(toggleRight).toHaveBeenCalledTimes(1);
    rerender(<WorkspaceTopBar {...props} homePanels={{ ...props.homePanels, leftOpen: !leftOpen, rightOpen: !rightOpen }} />);
    expect(screen.getByRole("button", { name: "切换右侧栏" })).toBe(right);
    expect(right).toHaveFocus();
    expect(right).toHaveAttribute("aria-expanded", String(!rightOpen));

    await user.click(screen.getByRole("button", { name: "打开全局搜索" }));
    const search = screen.getByRole("combobox", { name: "全局搜索" });
    expect(search).toHaveFocus();
    await user.type(search, "a");
    expect(props.onSearchInput).toHaveBeenCalledWith("a");
    rerender(<WorkspaceTopBar {...props} homePanels={{ ...props.homePanels, leftOpen: !leftOpen, rightOpen: !rightOpen, leftWidth: 320, rightWidth: 400 }} />);
    expect(search).toHaveFocus();
    expect(screen.getByRole("tab", { name: "我的工作区" })).toHaveAttribute("aria-selected", "true");
  });

  it.each([true, false])("keeps the icon-only Workspace first in the shared tablist with homePanels=%s", async (withHomePanels) => {
    const user = userEvent.setup();
    const onOpenWorkspace = vi.fn(), onOpenProject = vi.fn(), onDetachProject = vi.fn();
    const projects = ["Alpha", "Beta"].map((name, index) => ({ id: index + 1, name, kind: "normal" as const, status: "active" as const, rootPath: "/", quickNote: "", isArchived: false, createdAt: "", updatedAt: "", openTodoCount: 0 }));
    const props = {
      homePanels: withHomePanels ? { leftWidth: 280, workspaceName: "产品研发", leftOpen: true, rightOpen: true, toggleLeft: vi.fn(), toggleRight: vi.fn() } : undefined,
      projects, activeProjectId: null, workspaceActive: true,
      searchInput: "", onSearchInput: vi.fn(), searchResults: [], searching: false,
      onOpenProject, onOpenWorkspace, onDetachProject, onCloseProject: vi.fn(), onSwitchWorkspace: vi.fn(), onOpenSettings: vi.fn(), onSearchSelect: vi.fn(),
    };
    const { rerender } = render(<WorkspaceTopBar {...props} />);
    const list = screen.getByRole("tablist"), home = within(list).getByRole("tab", { name: "我的工作区" });
    expect(within(list).getAllByRole("tab").map(tab => tab.getAttribute("aria-label") || tab.textContent)).toEqual(["我的工作区", "Alpha", "Beta"]);
    expect(home).toHaveTextContent("");
    expect(home).toHaveAttribute("title", "工作区");
    expect(home).toHaveAttribute("aria-selected", "true");
    expect(home).toHaveAttribute("data-selected");
    expect(home).toHaveAttribute("tabindex", "0");
    expect(home.closest(".workspace-topbar__tab-scroll")).toBeNull();
    expect(home.closest(".workspace-topbar__navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭 我的工作区" })).toBeNull();
    fireEvent.pointerDown(home, { pointerId: 1, button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(onDetachProject).not.toHaveBeenCalled();
    act(() => home.focus());
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveFocus();
    expect(onOpenProject).toHaveBeenCalledWith(1);
    rerender(<WorkspaceTopBar {...props} workspaceActive={false} activeProjectId={1} />);
    expect(home).toHaveAttribute("aria-selected", "false");
    expect(home).not.toHaveAttribute("data-selected");
    await user.keyboard("{Home}");
    expect(home).toHaveFocus();
    expect(onOpenWorkspace).toHaveBeenCalledOnce();
    rerender(<WorkspaceTopBar {...props} showWorkspace={false} workspaceActive={false} activeProjectId={1} />);
    expect(screen.queryByRole("tab", { name: "我的工作区" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("tabindex", "0");
  });

  it("scrolls width-bounded project tabs with continuous edge masks and keeps close separate from activation", () => {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { callbacks.push(callback); } observe() {} disconnect() {} });
    const onOpen = vi.fn(), onClose = vi.fn();
    const projects = ["Alpha", "Beta"].map((name, index) => ({ id: index + 1, name, kind: "normal" as const, status: "active" as const, rootPath: "/", quickNote: "", isArchived: false, createdAt: "", updatedAt: "", openTodoCount: 0 }));
    try {
      render(<WorkspaceTopBar projects={projects} activeProjectId={1} showWorkspace={false} searchInput="" onSearchInput={vi.fn()} searchResults={[]} searching={false} onOpenProject={onOpen} onCloseProject={onClose} onOpenWorkspace={vi.fn()} onSwitchWorkspace={vi.fn()} onOpenSettings={vi.fn()} onSearchSelect={vi.fn()} />);
      const list = screen.getByRole("tablist", { name: "Workspace 与项目" });
      const viewport = list.querySelector<HTMLDivElement>(".workspace-topbar__tab-scroll")!, frame = viewport.parentElement!;
      let width = 300;
      Object.defineProperties(viewport, { clientWidth: { configurable: true, get: () => width }, scrollWidth: { configurable: true, value: 700 } });
      const resize = () => act(() => callbacks.forEach(callback => callback()));
      const edges = () => [frame.style.getPropertyValue("--tab-fade-left"), frame.style.getPropertyValue("--tab-fade-right")].map(Number);
      resize(); expect(edges()).toEqual([0, 1]);
      fireEvent.wheel(viewport, { deltaY: 32 }); expect(viewport.scrollLeft).toBe(32); expect(edges()).toEqual([.5, 1]);
      viewport.scrollLeft = 400; fireEvent.scroll(viewport); expect(edges()).toEqual([1, 0]);
      viewport.scrollLeft = 368; fireEvent.scroll(viewport); expect(edges()).toEqual([1, .5]);
      viewport.scrollLeft = 0; fireEvent.scroll(viewport); expect(edges()).toEqual([0, 1]);
      fireEvent.click(screen.getByRole("tab", { name: "Beta" }).closest(".workspace-topbar__tab")!);
      expect(onOpen).toHaveBeenCalledExactlyOnceWith(2);
      fireEvent.click(screen.getByRole("button", { name: "关闭 Beta" }));
      expect(onClose).toHaveBeenCalledExactlyOnceWith(2); expect(onOpen).toHaveBeenCalledTimes(1);
      width = 800; resize(); expect(edges()).toEqual([0, 0]); expect(screen.queryByRole("scrollbar")).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });
  it("keeps the fixed Workspace surface and nested Project indicator aligned while scrolling and revealing selection", () => {
    const onOpenWorkspace = vi.fn();
    const projects = ["Alpha", "Beta"].map((name, index) => ({ id: index + 1, name, kind: "normal" as const, status: "active" as const, rootPath: "/", quickNote: "", isArchived: false, createdAt: "", updatedAt: "", openTodoCount: 0 }));
    const props = { projects, activeProjectId: 1, workspaceActive: false, searchInput: "", onSearchInput: vi.fn(), searchResults: [], searching: false, onOpenProject: vi.fn(), onOpenWorkspace, onSwitchWorkspace: vi.fn(), onOpenSettings: vi.fn(), onSearchSelect: vi.fn() };
    const { rerender } = render(<WorkspaceTopBar {...props} />);
    const list = screen.getByRole("tablist");
    const viewport = list.querySelector<HTMLDivElement>(".workspace-topbar__tab-scroll")!;
    const indicator = list.querySelector<HTMLElement>(".workspace-topbar__indicator")!;
    const home = screen.getByRole("tab", { name: "我的工作区" });
    const alpha = screen.getByRole("tab", { name: "Alpha" }).closest<HTMLElement>(".workspace-topbar__tab")!;
    const beta = screen.getByRole("tab", { name: "Beta" }).closest<HTMLElement>(".workspace-topbar__tab")!;
    const rect = (left: number, width: number) => new DOMRect(left, 0, width, 40);
    vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => rect(100, 334));
    vi.spyOn(home, "getBoundingClientRect").mockImplementation(() => rect(104, 30));
    vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(() => rect(136, 300));
    vi.spyOn(alpha, "getBoundingClientRect").mockImplementation(() => rect(136 - viewport.scrollLeft, 96));
    vi.spyOn(beta, "getBoundingClientRect").mockImplementation(() => rect(536 - viewport.scrollLeft, 96));
    Object.defineProperties(viewport, { clientWidth: { configurable: true, value: 300 }, scrollWidth: { configurable: true, value: 700 } });
    fireEvent.scroll(viewport);
    expect(indicator.style.left).toBe("36px");
    expect(indicator.style.width).toBe("96px");
    expect(indicator.style.clipPath).toBe("inset(0 -10px 0 -10px)");
    viewport.scrollLeft = 32;
    fireEvent.scroll(viewport);
    expect(indicator.style.left).toBe("4px");
    expect(indicator.style.clipPath).toContain("32px");
    expect(home.getBoundingClientRect().left).toBe(104);
    rerender(<WorkspaceTopBar {...props} activeProjectId={2} />);
    expect(viewport.scrollLeft).toBe(200);
    fireEvent.scroll(viewport);
    expect(indicator.style.left).toBe("236px");
    rerender(<WorkspaceTopBar {...props} workspaceActive activeProjectId={2} />);
    expect(viewport.scrollLeft).toBe(200);
    expect(indicator.style.left).toBe("4px");
    expect(indicator.style.width).toBe("30px");
    expect(indicator.style.clipPath).toBe("none");
    expect(screen.getByRole("tab", { name: "Beta" })).toHaveAttribute("aria-selected", "false");
    fireEvent.click(home);
    expect(onOpenWorkspace).toHaveBeenCalledOnce();
  });

  it("exposes an explicit Workspace switch action", async () => {
    const user = userEvent.setup();
    const onSwitchWorkspace = vi.fn();

    render(
      <WorkspaceTopBar
        projects={[]}
        activeProjectId={null}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={onSwitchWorkspace}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "切换 Workspace" }));

    expect(onSwitchWorkspace).toHaveBeenCalledTimes(1);
  });

  it("prefetches a project from pointer and keyboard intent without opening it", () => {
    const onPrefetchProject = vi.fn();
    const onOpenProject = vi.fn();

    render(
      <WorkspaceTopBar
        projects={[
          {
            id: 2,
            name: "Beta",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 0,
          },
        ]}
        activeProjectId={1}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={onOpenProject}
        onPrefetchProject={onPrefetchProject}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    const tab = screen.getByRole("tab", { name: "Beta" });
    fireEvent.pointerEnter(tab);
    fireEvent.focus(tab);

    expect(onPrefetchProject).toHaveBeenNthCalledWith(1, 2);
    expect(onPrefetchProject).toHaveBeenNthCalledWith(2, 2);
    expect(onOpenProject).not.toHaveBeenCalled();

    fireEvent.click(tab);
    expect(onOpenProject).toHaveBeenCalledWith(2);
  });

  it("does not expose the internal Project status in navigation tabs", () => {
    render(
      <WorkspaceTopBar
        projects={[
          {
            id: 1,
            name: "Alpha",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 1,
          },
        ]}
        activeProjectId={1}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={vi.fn()}
        onOpenToday={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    expect(screen.getByRole("tab", { name: "Alpha" })).toBeInTheDocument();
    expect(screen.queryByText("active")).not.toBeInTheDocument();
  });

  it("handles search selection", async () => {
    const user = userEvent.setup();
    const onSearchSelect = vi.fn();

    render(
      <WorkspaceTopBar
        projects={[
          {
            id: 1,
            name: "Alpha",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 1,
          },
        ]}
        activeProjectId={1}
        workspaceActive={false}
        searchInput="bet"
        onSearchInput={vi.fn()}
        searchResults={[
          {
            kind: "project",
            id: 2,
            projectId: 2,
            title: "Beta",
            subtitle: "Archived project",
            matchedText: "Beta",
          },
        ]}
        searching={false}
        onOpenProject={vi.fn()}
        onCloseProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={onSearchSelect}
      />,
    );

    expect(screen.getByRole("tab", { name: "我的工作区" })).toBeInTheDocument();
    expect(screen.queryByText("ProjectMind")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ask" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "全局搜索" }));
    await user.click(screen.getByRole("option", { name: /beta/i }));
    expect(onSearchSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "project", projectId: 2 }));
  });

  it("exposes global search as a combobox and selects the active result with the keyboard", async () => {
    const user = userEvent.setup();
    const onSearchSelect = vi.fn();

    render(
      <WorkspaceTopBar
        projects={[]}
        activeProjectId={null}
        searchInput="记录"
        onSearchInput={vi.fn()}
        searchResults={[
          {
            kind: "workspace_note",
            id: 4,
            projectId: null,
            title: "工作区记录",
            subtitle: "Workspace",
            matchedText: "工作区记录",
          },
          {
            kind: "note",
            id: 8,
            projectId: 2,
            title: "项目记录",
            subtitle: "Alpha",
            matchedText: "项目记录",
          },
        ]}
        searching={false}
        onOpenProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={onSearchSelect}
      />,
    );

    const search = screen.getByRole("combobox", { name: "全局搜索" });
    await user.click(search);

    expect(search).toHaveAttribute("aria-expanded", "true");
    expect(search).toHaveAttribute("aria-controls", "workspace-search-results");
    expect(screen.getByRole("listbox", { name: "全局搜索结果" })).toBeInTheDocument();

    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");

    expect(onSearchSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "note", id: 8 }));
  });

  it("keeps IME confirmation in the search field and scrolls keyboard selection into view", () => {
    const onSearchSelect = vi.fn();
    render(<WorkspaceTopBar projects={[]} activeProjectId={null} searchInput="记录"
      onSearchInput={vi.fn()} searchResults={[{ kind: "workspace_note", id: 4, projectId: null,
        title: "工作区记录", subtitle: "Workspace", matchedText: "工作区记录" }]}
      searching={false} onOpenProject={vi.fn()} onOpenWorkspace={vi.fn()}
      onSwitchWorkspace={vi.fn()} onOpenSettings={vi.fn()} onSearchSelect={onSearchSelect} />);
    const input = screen.getByRole("combobox", { name: "全局搜索" });
    fireEvent.focus(input);
    expect(screen.getByRole("region", { name: "全局搜索结果滚动区域" })).toBeInTheDocument();
    const result = screen.getByRole("option");
    const scrollIntoView = vi.fn();
    result.scrollIntoView = scrollIntoView;
    fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onSearchSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSearchSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 4 }));
  });

  it("shows localized result kinds and the matched context", () => {
    render(
      <WorkspaceTopBar
        projects={[]}
        activeProjectId={null}
        showWorkspace={false}
        searchInput="预算"
        onSearchInput={vi.fn()}
        searchResults={[
          {
            kind: "note",
            id: 7,
            projectId: 2,
            title: "季度复盘记录",
            subtitle: "Alpha",
            matchedText: "…讨论下一季度预算和交付节奏…",
          },
        ]}
        searching={false}
        onOpenProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    fireEvent.focus(screen.getByRole("combobox", { name: "全局搜索" }));
    expect(screen.getByText("记录")).toBeInTheDocument();
    expect(screen.getByText("…讨论下一季度预算和交付节奏…")).toBeInTheDocument();
  });

  it("keeps Workspace and Project Todo results distinct and shows their sources", async () => {
    const user = userEvent.setup();
    const onSearchSelect = vi.fn();
    render(
      <WorkspaceTopBar
        projects={[]}
        activeProjectId={null}
        searchInput="同名 Todo"
        onSearchInput={vi.fn()}
        searchResults={[
          {
            kind: "todo",
            id: 7,
            scope: "workspace",
            projectId: null,
            source: "Workspace",
            title: "同名 Todo",
            subtitle: "Workspace",
            matchedText: "同名 Todo",
          },
          {
            kind: "todo",
            id: 7,
            scope: "project",
            projectId: 3,
            source: "Alpha",
            title: "同名 Todo",
            subtitle: "Alpha",
            matchedText: "同名 Todo",
          },
        ]}
        searching={false}
        onOpenProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={onSearchSelect}
      />,
    );

    fireEvent.focus(screen.getByRole("combobox", { name: "全局搜索" }));
    expect(screen.getAllByText("Workspace")).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "我的工作区" })).toHaveTextContent("");
    expect(screen.getByText("Alpha")).toBeInTheDocument();

    const results = screen.getAllByRole("option", { name: /同名 Todo/ });
    expect(results).toHaveLength(2);
    await user.click(results[0]);
    expect(onSearchSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "todo",
        scope: "workspace",
        projectId: null,
      }),
    );
  });

  it("shows a search error instead of reporting no matches", () => {
    render(
      <WorkspaceTopBar
        projects={[]}
        activeProjectId={null}
        showWorkspace={false}
        searchInput="预算"
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        searchError
        onOpenProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    fireEvent.focus(screen.getByRole("combobox", { name: "全局搜索" }));
    expect(screen.getByText("搜索失败，请稍后重试")).toBeInTheDocument();
    expect(screen.queryByText("没有匹配结果")).not.toBeInTheDocument();
  });

  it("shows searchable scope before the user types", () => {
    render(
      <WorkspaceTopBar
        projects={[]}
        activeProjectId={null}
        showWorkspace={false}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    fireEvent.focus(screen.getByRole("combobox", { name: "全局搜索" }));
    expect(screen.getByText("输入关键词，搜索 Workspace、项目、记录、Todo、文件和联系人")).toBeInTheDocument();
  });

  it("detects when a dragged tab is released outside the tab list", () => {
    expect(
      shouldDetachProjectTabRelease({
        tabListRect: {
          left: 0,
          right: 200,
          top: 0,
          bottom: 40,
        },
        dragging: true,
        clientX: 260,
        clientY: 20,
      }),
    ).toBe(true);
    expect(
      shouldDetachProjectTabRelease({
        tabListRect: {
          left: 0,
          right: 200,
          top: 0,
          bottom: 40,
        },
        dragging: true,
        clientX: 120,
        clientY: 20,
      }),
    ).toBe(false);
  });

  it("keeps normal clicks from detaching a project tab", async () => {
    const user = userEvent.setup();
    const onOpenProject = vi.fn();
    const onDetachProject = vi.fn();

    render(
      <WorkspaceTopBar
        projects={[
          {
            id: 1,
            name: "Alpha",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 1,
          },
        ]}
        activeProjectId={1}
        workspaceActive={false}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={onOpenProject}
        onCloseProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
        onDetachProject={onDetachProject}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Alpha" }));

    expect(onOpenProject).toHaveBeenCalledWith(1);
    expect(onDetachProject).not.toHaveBeenCalled();
  });

  it("opens the project tab context menu and detaches to a new window", async () => {
    const onDetachProject = vi.fn();

    render(
      <WorkspaceTopBar
        projects={[
          {
            id: 1,
            name: "Alpha",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 1,
          },
        ]}
        activeProjectId={1}
        workspaceActive={false}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={vi.fn()}
        onCloseProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
        onDetachProject={onDetachProject}
      />,
    );

    fireEvent.contextMenu(screen.getByRole("tab", { name: "Alpha" }), {
      clientX: 120,
      clientY: 88,
    });

    fireEvent.click(await screen.findByRole("menuitem", { name: "在新窗口中打开" }));

    expect(onDetachProject).toHaveBeenCalledWith(1);
  });

  it("keeps full titles while marking the active tab close button as persistent", () => {
    render(
      <WorkspaceTopBar
        projects={[
          {
            id: 1,
            name: "Alpha project with a very long title",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 1,
          },
          {
            id: 2,
            name: "Beta project with another very long title",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 1,
          },
        ]}
        activeProjectId={1}
        workspaceActive={false}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={vi.fn()}
        onCloseProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    expect(screen.getByRole("tab", { name: "我的工作区" })).toHaveAttribute("title", "工作区");
    expect(screen.getByRole("tab", { name: "Alpha project with a very long title" })).toHaveAttribute(
      "title",
      "Alpha project with a very long title",
    );
    expect(
      screen.getByRole("tab", {
        name: "Beta project with another very long title",
      }),
    ).toHaveAttribute("title", "Beta project with another very long title");

    expect(
      screen.getByRole("button", {
        name: "关闭 Alpha project with a very long title",
      }),
    ).toHaveClass("workspace-topbar__tab-close--persistent");
    expect(
      screen.getByRole("button", {
        name: "关闭 Beta project with another very long title",
      }),
    ).not.toHaveClass("workspace-topbar__tab-close--persistent");
  });

  it("uses roving tab stops and arrow keys across Workspace and Project tabs", async () => {
    const user = userEvent.setup();
    const onOpenProject = vi.fn();

    render(
      <WorkspaceTopBar
        projects={[
          {
            id: 1,
            name: "Alpha",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 1,
          },
          {
            id: 2,
            name: "Beta",
            kind: "normal",
            status: "active",
            rootPath: "/",
            quickNote: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            openTodoCount: 1,
          },
        ]}
        activeProjectId={1}
        workspaceActive={false}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={onOpenProject}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    const workspaceTab = screen.getByRole("tab", { name: "我的工作区" });
    const alphaTab = screen.getByRole("tab", { name: "Alpha" });
    const betaTab = screen.getByRole("tab", { name: "Beta" });

    expect(workspaceTab).toHaveAttribute("tabindex", "-1");
    expect(alphaTab).toHaveAttribute("tabindex", "0");
    expect(betaTab).toHaveAttribute("tabindex", "-1");

    alphaTab.focus();
    await user.keyboard("{ArrowRight}");

    expect(betaTab).toHaveFocus();
    expect(onOpenProject).toHaveBeenCalledWith(2);
  });

  it("keeps global search reachable through the compact top-bar entry", async () => {
    const user = userEvent.setup();

    render(
      <WorkspaceTopBar
        projects={[]}
        activeProjectId={null}
        searchInput=""
        onSearchInput={vi.fn()}
        searchResults={[]}
        searching={false}
        onOpenProject={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSwitchWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onSearchSelect={vi.fn()}
      />,
    );

    const compactEntry = screen.getByRole("button", { name: "打开全局搜索" });
    await user.click(compactEntry);

    const search = screen.getByRole("combobox", { name: "全局搜索" });
    expect(search).toHaveFocus();
    expect(compactEntry).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");

    expect(compactEntry).toHaveFocus();
    expect(compactEntry).toHaveAttribute("aria-expanded", "false");
  });
});
