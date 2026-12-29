import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { queryKeys } from "../../lib/queryKeys";
import { closeFilePreview, useFilePreviewStore } from "../../state/file-preview-store";
import type { DocumentRecord, ProjectTagRecord } from "../../lib/types";
import { createUiStoreState, useUiStore } from "../../state/ui-store";
import { useFeedbackStore } from "../../state/feedback-store";
import { ProjectSidebar } from "./ProjectSidebar";

const nativeVersionMocks = vi.hoisted(() => ({binding:vi.fn(async()=>({workspaceId:"w",generation:"g"})),list:vi.fn()}));
const ownerMoveMocks = vi.hoisted(() => ({ move: vi.fn(), projects: vi.fn() }));
vi.mock("../../services/contentOwnerMoveApi", () => ({ moveContentOwner: ownerMoveMocks.move }));
vi.mock("../../services/recordDocumentApi",()=>({recordDocumentApi:{bindingGet:nativeVersionMocks.binding}}));
vi.mock("../../services/fileDocumentApi",()=>({fileDocumentApi:{versionsList:nativeVersionMocks.list}}));
const fileOpenMocks = vi.hoisted(() => ({ open: vi.fn(async () => undefined), resolve: vi.fn() }));
vi.mock("../../services/projectFileApi", () => ({ projectFileApi: { openLocal: fileOpenMocks.open, resolve: fileOpenMocks.resolve } }));
const trashMocks = vi.hoisted(() => ({ prepare: vi.fn(), trash: vi.fn() }));
vi.mock("../../services/projectDirectoryApi", () => ({ projectDirectoryApi: { prepareTrash: trashMocks.prepare, trash: trashMocks.trash } }));
const documentMutationMocks = vi.hoisted(() => ({
  documentMetaMutation: { mutate: vi.fn(), isPending: false },
  documentAddVersionMutation: { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false },
  documentDeleteMutation: { mutate: vi.fn(), isPending: false },
}));

const desktopApiMocks = vi.hoisted(() => ({
  fileCommand: vi.fn(),
  pickFiles: vi.fn<(input?: unknown) => Promise<string[]>>(async () => []),
  openFile: vi.fn(async () => undefined),
  revealInExplorer: vi.fn(async () => undefined),
  confirm: vi.fn(async () => true),
}));

const projectMindApiMocks = vi.hoisted(() => ({
  documentListVersions: vi.fn(async () => []),
  projectTagSettingsGet: vi.fn(async () => ({ tags: [] as ProjectTagRecord[] })),
  documentImport: vi.fn(async ({ projectId, sourcePath }: { projectId: number; sourcePath: string }) =>
    buildDocument({ projectId, name: sourcePath.split("/").pop() ?? "brief.pdf", baseName: sourcePath.split("/").pop() ?? "brief.pdf" }),
  ),
}));

vi.mock("../../hooks/useDocumentMutations", () => ({
  useDocumentMutations: () => documentMutationMocks,
}));

vi.mock("../../services/desktopApi", () => ({
  desktopApi: {
    fileCommand: desktopApiMocks.fileCommand,
    pickFiles: desktopApiMocks.pickFiles,
    openFile: desktopApiMocks.openFile,
    revealInExplorer: desktopApiMocks.revealInExplorer,
    confirm: desktopApiMocks.confirm,
  },
}));

vi.mock("../../services/projectMindApi", () => ({
  projectMindApi: {
    projectsList: ownerMoveMocks.projects,
    projectTagSettingsGet: projectMindApiMocks.projectTagSettingsGet,
    documentListVersions: projectMindApiMocks.documentListVersions,
    documentImport: projectMindApiMocks.documentImport,
  },
}));

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  queryClient.setQueryData(queryKeys.workspaceStatus, { currentWorkspace: { rootPath: "/tmp/workspace" } });
  return render(ui, { wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> });
}

describe("ProjectSidebar", () => {
  it.each(["list", "tree"])("moves the same File through the shared %s menu controls", async presentation => {
    ownerMoveMocks.projects.mockResolvedValue([{ id: 8, name: "目标项目" }]);
    ownerMoveMocks.move.mockReset().mockResolvedValue(undefined);
    const document = buildDocument({ id: 41 });
    renderWithProviders(<ProjectSidebar filesOnly project={{ id: 1, name: "Alpha", rootPath: "/project" }}
      documents={[document]} onOpenProject={vi.fn()} fileContent={presentation === "tree" ? controls =>
        <button onContextMenu={event => { event.preventDefault(); controls.openContextMenu(document, event.clientX, event.clientY); }}>树文件</button> : undefined} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: presentation === "tree" ? "树文件" : /^brief.pdf/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "移动到…" }));
    fireEvent.click(await screen.findByRole("radio", { name: /目标项目/ }));
    fireEvent.click(screen.getByRole("button", { name: "移动" }));
    await waitFor(() => expect(ownerMoveMocks.move).toHaveBeenCalledWith({ workspaceRoot: "/tmp/workspace", binding: { workspaceId: "w", generation: "g" },
      sourceProjectId: 1, destinationProjectId: 8, object: { kind: "file", id: 41 } }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "移动文件" })).not.toBeInTheDocument());
    expect(desktopApiMocks.openFile).not.toHaveBeenCalled();
  });
  it("observes a list mounted after initial expansion so filtered selections cannot return", async () => {
    useUiStore.setState({ projectSidebarCollapsed: true, projectSidebarTab: "files" });
    const documents = [1, 2, 3].map(id => buildDocument({ id, name: `file-${id}.txt`, baseName: `file-${id}.txt`, managedPath: `/files/file-${id}.txt` }));
    const component = (query: string) => <ProjectSidebar project={{ id: 1, name: "Alpha", rootPath: "/files" }}
      documents={documents} fileFilter={{ query, tagId: null }} onOpenProject={() => undefined} />;
    const view = renderWithProviders(component(""));
    expect(screen.queryByRole("button", { name: /^file-1.txt/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开项目侧边栏" }));
    const first = screen.getByRole("button", { name: /^file-1.txt/ });
    const second = screen.getByRole("button", { name: /^file-2.txt/ });
    fireEvent.click(first, { ctrlKey: true });fireEvent.click(second, { ctrlKey: true });
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "true");
    view.rerender(component("file-3"));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^file-1.txt/ })).not.toBeInTheDocument());
    view.rerender(component(""));
    expect(screen.getByRole("button", { name: /^file-1.txt/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /^file-2.txt/ })).toHaveAttribute("aria-pressed", "false");
  });

  it.each([1, null])("selects a visible range and toggles individual Files before one Trash confirmation (owner=%s)", async owner => {
    const documents = [1, 2, 3, 4].map(id => buildDocument({ id, projectId: owner, name: `file-${id}.txt`, baseName: `file-${id}.txt`, managedPath: `/files/file-${id}.txt` }));
    fileOpenMocks.resolve.mockImplementation(async (_binding, object) => ({ state: "ready", relativePath: `file-${object.id}.txt` }));
    trashMocks.prepare.mockImplementation(async ({ relativePath }) => ({ kind: "file", relativePath, token: relativePath, identityToken: relativePath,
      files: [{ fileId: Number(relativePath.match(/\d+/)?.[0]), revision: 1 }] }));
    trashMocks.trash.mockResolvedValue({ relativePath: null, fileIds: [] });
    renderWithProviders(<ProjectSidebar filesOnly fileScope={{ workspaceRoot: "/tmp/workspace", projectId: owner, name: "Files", rootPath: "/files" }} documents={documents} onOpenProject={() => undefined} />);
    const rows = within(screen.getByRole("region", { name: owner === null ? "工作区文件列表" : "项目文件列表" })).getAllByRole("button", { name: /^file-/ });
    fireEvent.click(rows[0]);
    fireEvent.click(rows[2], { shiftKey: true });
    expect(rows.map(row => row.getAttribute("aria-pressed"))).toEqual(["true", "true", "true", "false"]);
    fireEvent.click(rows[1], { ctrlKey: true });
    fireEvent.click(rows[3], { metaKey: true });
    expect(rows.map(row => row.getAttribute("aria-pressed"))).toEqual(["true", "false", "true", "true"]);
    fireEvent.contextMenu(rows[2]);
    const action = await screen.findByRole("menuitem", { name: "删除所选 3 项" });
    expect(screen.queryByRole("menuitem", { name: "重命名" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "使用系统默认应用打开" })).not.toBeInTheDocument();
    fireEvent.click(action);
    await waitFor(() => expect(trashMocks.trash).toHaveBeenCalledTimes(3));
    expect(desktopApiMocks.confirm).toHaveBeenCalledOnce();
    expect(trashMocks.prepare).toHaveBeenCalledTimes(6);
    expect(trashMocks.trash.mock.calls.map(([input]) => input.relativePath)).toEqual([rows[0], rows[2], rows[3]].map(row => row.dataset.fileSelectionPath));
    for (const [input] of trashMocks.trash.mock.calls) expect(input).toMatchObject({ binding: { workspaceId: "w", generation: "g" }, projectId: owner, confirmed: true });
    await waitFor(() => expect(rows.every(row => row.getAttribute("aria-pressed") === "false")).toBe(true));
    expect(documentMutationMocks.documentDeleteMutation.mutate).not.toHaveBeenCalled();
    expect(useFilePreviewStore.getState().request).toBeNull();
  });

  it("handles macOS Control primary contextmenu without opening a menu or toggling twice", async () => {
    renderWithProviders(<ProjectSidebar filesOnly project={{ id: 1, name: "Alpha", rootPath: "/files" }}
      documents={[1, 2].map(id => buildDocument({ id, name: `file-${id}.txt`, baseName: `file-${id}.txt`, managedPath: `/files/file-${id}.txt` }))} onOpenProject={() => undefined} />);
    const rows = screen.getAllByRole("button", { name: /^file-/ });
    for (const row of rows) {
      fireEvent.mouseDown(row, { button: 0, ctrlKey: true });
      fireEvent.contextMenu(row, { button: 2, ctrlKey: true });
      fireEvent.click(row, { ctrlKey: true });
    }
    expect(rows.every(row => row.getAttribute("aria-pressed") === "true")).toBe(true);
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
    fireEvent.mouseDown(rows[0], { button: 2, ctrlKey: true });
    fireEvent.contextMenu(rows[0], { button: 2, ctrlKey: true });
    expect(await screen.findByRole("menuitem", { name: "删除所选 2 项" })).toBeVisible();
    expect(useFilePreviewStore.getState().request).toBeNull();
  });

  it("keeps only failed Files selected after a partial Trash result", async () => {
    fileOpenMocks.resolve.mockImplementation(async (_binding, object) => ({ state: "ready", relativePath: `file-${object.id}.txt` }));
    trashMocks.prepare.mockImplementation(async ({ relativePath }) => ({ kind: "file", relativePath, token: relativePath, identityToken: relativePath,
      files: [{ fileId: Number(relativePath.match(/\d+/)?.[0]), revision: 1 }] }));
    trashMocks.trash.mockImplementation(async ({ relativePath }) => { if (relativePath === "file-2.txt") throw new Error("文件正在使用"); return { relativePath: null, fileIds: [1] }; });
    renderWithProviders(<ProjectSidebar filesOnly project={{ id: 1, name: "Alpha", rootPath: "/files" }}
      documents={[1, 2].map(id => buildDocument({ id, name: `file-${id}.txt`, baseName: `file-${id}.txt`, managedPath: `/files/file-${id}.txt` }))} onOpenProject={() => undefined} />);
    const first = screen.getByRole("button", { name: /^file-1.txt/ });
    const second = screen.getByRole("button", { name: /^file-2.txt/ });
    fireEvent.click(first, { ctrlKey: true });fireEvent.click(second, { ctrlKey: true });
    fireEvent.contextMenu(first);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除所选 2 项" }));
    await waitFor(() => expect(first).toHaveAttribute("aria-pressed", "false"));
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(useFeedbackStore.getState().toasts).toEqual([expect.objectContaining({ title: "已移入回收站 1 项，1 项未删除", detail: expect.stringContaining("文件正在使用") })]);
  });

  it("prunes filtered selections and replaces the group when right clicking an unselected File", async () => {
    const documents = [1, 2, 3].map(id => buildDocument({ id, name: `file-${id}.txt`, baseName: `file-${id}.txt`, managedPath: `/files/file-${id}.txt` }));
    const component = (query: string) => <ProjectSidebar filesOnly project={{ id: 1, name: "Alpha", rootPath: "/files" }}
      documents={documents} fileFilter={{ query, tagId: null }} onOpenProject={() => undefined} />;
    const view = renderWithProviders(component(""));
    const rows = screen.getAllByRole("button", { name: /^file-/ });
    fireEvent.click(rows[0], { ctrlKey: true });fireEvent.click(rows[1], { ctrlKey: true });
    fireEvent.contextMenu(rows[2]);
    expect(await screen.findByRole("menuitem", { name: "删除" })).toBeVisible();
    expect(rows.map(row => row.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    view.rerender(component("file-1"));
    await waitFor(() => expect(screen.queryByRole("menuitem")).not.toBeInTheDocument());
    view.rerender(component(""));
    expect(screen.getAllByRole("button", { name: /^file-/ }).every(row => row.getAttribute("aria-pressed") === "false")).toBe(true);
  });

  it.each([1, null].flatMap(owner => [false, true].map(tree => ({ owner, tree }))))(
    "opens the current original by native File identity from the shared menu (owner=$owner, tree=$tree)", async ({ owner, tree }) => {
      const document = buildDocument({ id: 29, projectId: owner, managedPath: "/stale/brief.pdf", historyDirPath: "/history/v1" });
      renderWithProviders(<ProjectSidebar filesOnly fileScope={{ workspaceRoot: "/tmp/workspace", projectId: owner, name: "Files", rootPath: "/files" }}
        documents={tree ? [] : [document]} onOpenProject={() => undefined}
        fileContent={tree ? controls => <button onContextMenu={() => controls.openContextMenu(document, 10, 10)}>tree file</button> : undefined} />);
      fireEvent.contextMenu(screen.getByRole("button", { name: tree ? "tree file" : /^brief.pdf/ }));
      const open = await screen.findByRole("menuitem", { name: "使用系统默认应用打开" });
      await waitFor(() => expect(nativeVersionMocks.binding).toHaveBeenCalledWith("/tmp/workspace"));
      // Reopening a Workspace after selecting this File must not rebind the
      // action. Native opening receives the menu's original generation.
      nativeVersionMocks.binding.mockResolvedValueOnce({ workspaceId: "other", generation: "reopened" });
      fireEvent.click(open);
      await waitFor(() => expect(fileOpenMocks.open).toHaveBeenCalledExactlyOnceWith({ workspaceId: "w", generation: "g" }, {
        workspaceId: "w", scope: owner === null ? { kind: "workspace" } : { kind: "project", projectId: owner }, kind: "file", id: "29",
      }));
      expect(desktopApiMocks.openFile).not.toHaveBeenCalled();
      expect(useFilePreviewStore.getState().request).toBeNull();
    },
  );

  it("disables default opening for a missing original", async () => {
    renderWithProviders(<ProjectSidebar filesOnly project={{ id: 1, name: "Alpha", rootPath: "/project" }}
      documents={[buildDocument({ health: "missing" })]} onOpenProject={() => undefined} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: /^brief.pdf/ }));
    expect(await screen.findByRole("menuitem", { name: "使用系统默认应用打开" })).toBeDisabled();
    expect(fileOpenMocks.open).not.toHaveBeenCalled();
  });

  it("reports native default-opener failures without opening a cached path", async () => {
    fileOpenMocks.open.mockRejectedValueOnce(new Error("原件已被移走，请刷新后重试"));
    renderWithProviders(<ProjectSidebar filesOnly project={{ id: 1, name: "Alpha", rootPath: "/project" }}
      documents={[buildDocument()]} onOpenProject={() => undefined} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: /^brief.pdf/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "使用系统默认应用打开" }));
    await waitFor(() => expect(useFeedbackStore.getState().toasts).toEqual([expect.objectContaining({
      tone: "error", title: "使用系统默认应用打开失败", detail: expect.stringContaining("原件已被移走"),
    })]));
    expect(desktopApiMocks.openFile).not.toHaveBeenCalled();
  });

  it("retires a pending default-open action when the File owner changes", async () => {
    let finish!: (value: { workspaceId: string; generation: string }) => void;
    nativeVersionMocks.binding.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const component = (owner: number) => <ProjectSidebar filesOnly project={{ id: owner, name: "Project", rootPath: `/project-${owner}` }}
      documents={[buildDocument({ projectId: owner })]} onOpenProject={() => undefined} />;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(queryKeys.workspaceStatus, { currentWorkspace: { rootPath: "/tmp/workspace" } });
    const view = render(component(1), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    fireEvent.contextMenu(screen.getByRole("button", { name: /^brief.pdf/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "使用系统默认应用打开" }));
    view.rerender(component(2));
    await act(async () => { finish({ workspaceId: "w", generation: "g" }); });
    expect(fileOpenMocks.open).not.toHaveBeenCalled();
    expect(useFeedbackStore.getState().toasts).toEqual([]);
  });

  it("uses the same File rail for Workspace ownership without a placeholder Project", async () => {
    const document = buildDocument({ id: 29, projectId: null, name: "workspace.md", baseName: "workspace.md", managedPath: "/tmp/workspace/files/workspace.md" });
    renderWithProviders(<ProjectSidebar filesOnly fileScope={{ workspaceRoot: "/tmp/workspace", projectId: null, name: "工作区", rootPath: "/tmp/workspace/files" }} documents={[document]} onOpenProject={() => undefined} />);
    expect(screen.getByRole("region", { name: "工作区文件列表" })).toHaveTextContent("workspace.md");
    fireEvent.click(screen.getByText("workspace.md"));
    await waitFor(() => expect(useFilePreviewStore.getState().request).toMatchObject({ workspaceRoot: "/tmp/workspace", projectId: null, documentId: 29 }));
    expect(projectMindApiMocks.projectTagSettingsGet).toHaveBeenCalledWith({ projectId: null }, { workspaceId: "w", generation: "g" });
  });
  it("keeps the tree toggle and file import together in the title row in either presentation", async () => {
    const view = renderWithProviders(<ProjectSidebar filesOnly resident fileFilter={{ query: "", tagId: null }}
      fileHeaderActions={<button type="button">文件树展示</button>} fileContent={<div>文件树内容</div>}
      project={{ id: 1, name: "Alpha", rootPath: "/project" }} documents={[]} onOpenProject={vi.fn()} />);
    const add = screen.getByRole("button", { name: "导入文件" });
    const toggle = screen.getByRole("button", { name: "文件树展示" });
    expect(add.closest(".home-side__heading")).toContainElement(screen.getByRole("heading", { name: "文件" }));
    expect(add.parentElement?.lastElementChild).toBe(add);
    expect(add.parentElement).toContainElement(toggle);
    fireEvent.click(add);
    await waitFor(() => expect(desktopApiMocks.pickFiles).toHaveBeenCalledOnce());
    expect(screen.getByText("文件树内容")).toBeVisible();
    view.unmount();
  });

  it("uses the shared query and tag without a second search input and keeps file actions", async () => {
    const documents = [
      buildDocument({ id: 1, name: "交付.pdf", baseName: "交付.pdf", tags: [{ id: 7, label: "交付", colorKey: "blue" }] }),
      buildDocument({ id: 2, name: "预算.pdf", baseName: "预算.pdf" }),
    ];
    const view = renderWithProviders(<ProjectSidebar filesOnly resident fileFilter={{ query: "交付", tagId: 7 }}
      project={{ id: 1, name: "Alpha", rootPath: "/project" }} documents={documents} onOpenProject={vi.fn()} />);
    expect(screen.queryByRole("textbox", { name: "搜索文件" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导入文件" })).toBeInTheDocument();
    const list = screen.getByRole("region", { name: "项目文件列表" });
    expect(list).toHaveTextContent("交付.pdf");
    expect(list).not.toHaveTextContent("预算.pdf");
    view.unmount();
    renderWithProviders(<ProjectSidebar filesOnly resident fileFilter={{ query: "", tagId: null }}
      project={{ id: 1, name: "Alpha", rootPath: "/project" }} documents={documents} onOpenProject={vi.fn()} />);
    expect(screen.getByRole("region", { name: "项目文件列表" })).toHaveTextContent("预算.pdf");
  });
  beforeEach(() => {
    closeFilePreview();
    nativeVersionMocks.binding.mockReset();nativeVersionMocks.binding.mockResolvedValue({workspaceId:"w",generation:"g"});nativeVersionMocks.list.mockReset();
    fileOpenMocks.open.mockReset();fileOpenMocks.open.mockResolvedValue(undefined);
    fileOpenMocks.resolve.mockReset();
    trashMocks.prepare.mockReset();trashMocks.trash.mockReset();
    desktopApiMocks.confirm.mockReset();desktopApiMocks.confirm.mockResolvedValue(true);
    useFeedbackStore.setState({ toasts: [] });
    documentMutationMocks.documentMetaMutation.mutate.mockReset();
    documentMutationMocks.documentAddVersionMutation.mutate.mockReset();
    documentMutationMocks.documentAddVersionMutation.mutateAsync.mockReset();
    documentMutationMocks.documentDeleteMutation.mutate.mockReset();
    desktopApiMocks.fileCommand.mockReset().mockImplementation(async (command,args) => command === "file_drop_plan"
    ? {parentIdentity:"root",entries:args.paths.map((sourcePath:string)=>({sourcePath,relativePath:sourcePath.split("/").pop(),sourceStamp:"stamp",directory:false,problem:null,conflict:null}))}
    : command === "file_drop_prepare" ? { intentId: "intent" } : { documentId: 21, versionNumber: 1, contentHash: "h", noChange: false, cleanupWarning: null });
    desktopApiMocks.pickFiles.mockReset();
    desktopApiMocks.openFile.mockReset();
    desktopApiMocks.revealInExplorer.mockReset();
    projectMindApiMocks.documentListVersions.mockReset();
    projectMindApiMocks.documentListVersions.mockResolvedValue([]);
    projectMindApiMocks.projectTagSettingsGet.mockReset();
    projectMindApiMocks.documentImport.mockReset();

    desktopApiMocks.pickFiles.mockResolvedValue([]);
    desktopApiMocks.openFile.mockResolvedValue(undefined);
    desktopApiMocks.revealInExplorer.mockResolvedValue(undefined);
    projectMindApiMocks.projectTagSettingsGet.mockResolvedValue({ tags: [] });
    projectMindApiMocks.documentImport.mockImplementation(
      async ({ projectId, sourcePath }: { projectId: number; sourcePath: string }) =>
        buildDocument({
          projectId,
          name: sourcePath.split("/").pop() ?? "brief.pdf",
          baseName: sourcePath.split("/").pop() ?? "brief.pdf",
          managedPath: sourcePath,
          originalPath: sourcePath,
        }),
    );

    useUiStore.setState(createUiStoreState());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("places voice creation before text creation and invokes each independently", () => {
    const onCreateVoiceRecord = vi.fn();
    const onCreateRecord = vi.fn();
    renderWithProviders(<ProjectSidebar project={{ id: 1, name: "Alpha", rootPath: "/project" }}
      onOpenProject={vi.fn()} onCreateRecord={onCreateRecord} onCreateVoiceRecord={onCreateVoiceRecord} />);
    const voice = screen.getByRole("button", { name: "新增语音记录" });
    const text = screen.getByRole("button", { name: "新增记录" });
    expect(voice).toHaveAttribute("title", "新增语音记录");
    expect(voice.nextElementSibling).toBe(text);
    expect(voice).toBeEnabled();
    fireEvent.click(voice);
    expect(onCreateVoiceRecord).toHaveBeenCalledOnce();
    expect(onCreateRecord).not.toHaveBeenCalled();
    fireEvent.click(text);
    expect(onCreateRecord).toHaveBeenCalledOnce();
    expect(onCreateVoiceRecord).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(screen.queryByRole("button", { name: "新增语音记录" })).not.toBeInTheDocument();
  });

  it("disables only voice creation while pending", () => {
    const onCreateVoiceRecord = vi.fn();
    const onCreateRecord = vi.fn();
    renderWithProviders(<ProjectSidebar project={{ id: 1, name: "Alpha", rootPath: "/project" }}
      onOpenProject={vi.fn()} onCreateRecord={onCreateRecord} onCreateVoiceRecord={onCreateVoiceRecord} creatingVoiceRecord />);
    const voice = screen.getByRole("button", { name: "新增语音记录" });
    expect(voice).toBeDisabled();
    fireEvent.click(voice);
    expect(onCreateVoiceRecord).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "新增记录" }));
    expect(onCreateRecord).toHaveBeenCalledOnce();
  });

  it("hides voice creation when no callback is supplied", () => {
    renderWithProviders(<ProjectSidebar project={{ id: 1, name: "Alpha", rootPath: "/project" }} onOpenProject={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "新增语音记录" })).not.toBeInTheDocument();
  });

  it("selects only the focused file and hides visible tags while preserving filtering and management", async () => {
    const documents = [
      buildDocument({ id: 41, name: "交付.pdf", baseName: "交付.pdf", tags: [{ id: 7, label: "交付", colorKey: "blue" }] }),
      buildDocument({ id: 42, name: "预算.pdf", baseName: "预算.pdf" }),
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const component = (activeFileId: number | null, tagId: number | null = null) => <QueryClientProvider client={client}>
      <ProjectSidebar filesOnly resident fileFilter={{ query: "", tagId }} activeFileId={activeFileId}
        project={{ id: 1, name: "Alpha", rootPath: "/project" }} documents={documents} onOpenProject={vi.fn()} />
    </QueryClientProvider>;
    const view = render(component(41));
    const list = screen.getByRole("region", { name: "项目文件列表" });
    const delivery = within(list).getByRole("button", { name: /^交付.pdf/ });
    const budget = within(list).getByRole("button", { name: /^预算.pdf/ });
    expect(delivery).toHaveClass("is-active");
    expect(budget).not.toHaveClass("is-active");
    expect(within(list).queryByText("交付", { exact: true })).toBeNull();
    view.rerender(component(42));
    expect(delivery).not.toHaveClass("is-active");
    expect(budget).toHaveClass("is-active");
    view.rerender(component(null, 7));
    expect(within(list).queryByRole("button", { name: /^预算.pdf/ })).toBeNull();
    expect(within(list).getByRole("button", { name: /^交付.pdf/ })).not.toHaveClass("is-active");
    fireEvent.contextMenu(delivery);
    expect(await screen.findByPlaceholderText("新增标签")).toBeInTheDocument();
  });

  it("portals the file menu outside transformed ancestors and clamps its measured dimensions", async () => {
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("aria-label") === "文件操作"
        ? { width: 240, height: 210, left: 0, top: 0, right: 240, bottom: 210, x: 0, y: 0, toJSON() {} }
        : originalRect.call(this);
    });
    try {
      const view = renderWithProviders(<div style={{ transform: "translateX(120px)" }}><ProjectSidebar filesOnly resident
        project={{ id: 1, name: "Alpha", rootPath: "/project" }} documents={[buildDocument({ id: 41 })]} onOpenProject={vi.fn()} /></div>);
      fireEvent.contextMenu(screen.getByRole("button", { name: /^brief.pdf/ }), { clientX: window.innerWidth - 10, clientY: window.innerHeight - 10 });
      const menu = await screen.findByRole("menu", { name: "文件操作" });
      expect(menu.parentElement).toBe(document.body);
      expect(view.container).not.toContainElement(menu);
      expect(menu).toHaveStyle({ left: `${window.innerWidth - 252}px`, top: `${window.innerHeight - 222}px` });
      expect(await within(menu).findByPlaceholderText("新增标签")).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(menu).not.toBeInTheDocument();
    } finally { rect.mockRestore(); }
  });

  it("chooses a sidebar file version without also opening the latest file", async () => {
    const document = buildDocument({ id: 29, name: "brief.pdf", baseName: "brief.pdf", currentVersionNumber: 2, versionCount: 2 });
    const versions = [2, 1].map(versionNumber => ({ id: versionNumber, documentId: 29, versionNumber, name: "brief.pdf", sourcePath: "/source", managedPath: "/managed", createdAt: "2026-10-15T10:00:00Z" }));
    nativeVersionMocks.list.mockResolvedValue({object:{workspaceId:"w",scope:{kind:"project",projectId:1},kind:"file",id:"29"},currentVersionNumber:2,currentContentHash:"hash",versions:versions.map(version=>({...version,id:String(version.id),contentHash:"hash",isCurrent:version.versionNumber===2})),nextCursor:null});
    renderWithProviders(<ProjectSidebar filesOnly project={{ id: 1, name: "Alpha", rootPath: "/tmp/project" }} documents={[document]} onOpenProject={() => undefined} />);
    expect(nativeVersionMocks.list).not.toHaveBeenCalled();
    const trigger = screen.getByRole("button", { name: "选择 brief.pdf 的版本" });
    trigger.focus();
    expect(trigger).toHaveFocus();
    expect(trigger).not.toBeDisabled();
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu");
    const old = await within(menu).findByRole("menuitemradio", {name:"v1",exact:true});
    expect(within(menu).getByRole("menuitemradio", { name: "v2", exact: true })).toHaveAttribute("aria-checked", "true");
    expect(within(menu).getByRole("menuitem", {name:"查看历史与比较"})).toBeVisible();
    expect(useFilePreviewStore.getState().request).toBeNull();
    fireEvent.click(old);
    await waitFor(() => expect(useFilePreviewStore.getState().request).toMatchObject({ documentId:29, versionNumber:1 }));
    expect(desktopApiMocks.openFile).not.toHaveBeenCalled();
  });

  it("opens an HTML file from the existing file rail without invoking the desktop opener", async () => {
    const html = buildDocument({ id: 29, name: "report.htm", baseName: "report.htm", mimeType: "text/html" });
    const onOpenDocument = vi.fn();
    renderWithProviders(<ProjectSidebar filesOnly project={{ id: 1, name: "Alpha", rootPath: "/tmp/project" }} documents={[html]} onOpenProject={() => undefined} onOpenDocument={onOpenDocument} />);
    fireEvent.click(screen.getByText("report.htm"));
    await waitFor(() => expect(useFilePreviewStore.getState().request).toEqual({ workspaceRoot: "/tmp/workspace", projectId: 1, documentId: 29, title: "report.htm" }));
    expect(desktopApiMocks.openFile).not.toHaveBeenCalled();
    expect(onOpenDocument).not.toHaveBeenCalled();
    closeFilePreview();
    screen.getByRole("button", { name: "report.htm", exact: true }).focus();
    await userEvent.setup().keyboard("{Enter}");
    await waitFor(() => expect(useFilePreviewStore.getState().request?.documentId).toBe(29));
    expect(onOpenDocument).not.toHaveBeenCalled();
  });

  it("opens the project overview, navigates records, and toggles collapse", async () => {
    const user = userEvent.setup();
    const onOpenProject = vi.fn();
    const onOpenRecord = vi.fn();
    const onCreateRecord = vi.fn();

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
            tags: [{ id: 1, label: "产品评审", colorKey: "blue" as const }],
            updatedAt: "2026-04-06T08:00:00.000Z",
          },
          {
            id: 12,
            title: "Budget Sync",
            typeLabel: "同步记录",
            contentMarkdown: "预算同步",
            tags: [],
            updatedAt: "2026-04-06T09:00:00.000Z",
          },
        ]}
        activeRecordId={11}
        onOpenProject={onOpenProject}
        onOpenRecord={onOpenRecord}
        onCreateRecord={onCreateRecord}
      />,
    );

    expect(screen.getByText("Alpha Project")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "记录" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("Kickoff Review")).toBeInTheDocument();
    expect(screen.getAllByText("产品评审")).toHaveLength(2);

    await user.click(screen.getByText("Alpha Project").closest("button")!);
    expect(onOpenProject).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "新增记录" }));
    expect(onCreateRecord).toHaveBeenCalledTimes(1);

    await user.click(screen.getByText("Budget Sync").closest("button")!);
    expect(onOpenRecord).toHaveBeenCalledWith(12);

    await user.click(screen.getByRole("button", { name: "收起项目侧边栏" }));
    expect(useUiStore.getState().projectSidebarCollapsed).toBe(true);
    expect(
      screen.getByRole("button", { name: "展开项目侧边栏" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Budget Sync")).not.toBeInTheDocument();

    expect(screen.getByRole("button", { name: "展开项目侧边栏" })).toBeInTheDocument();
  });

  it("imports files from the picker in the files tab", async () => {
    const user = userEvent.setup();
    desktopApiMocks.pickFiles.mockResolvedValueOnce(["/tmp/alpha-project/brief.pdf"]);

    renderWithProviders(
      <ProjectSidebar
        project={{
          id: 1,
          name: "Alpha Project",
          rootPath: "/tmp/alpha-project",
          isArchived: false,
        }}
        records={[]}
        documents={[]}
        onOpenProject={vi.fn()}
        onOpenRecord={vi.fn()}
        onCreateRecord={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "文件" }));
    await user.click(screen.getByRole("button", { name: "导入文件" }));

    await waitFor(() => {
      expect(projectMindApiMocks.documentImport).toHaveBeenCalledWith({
        projectId: 1,
        sourcePath: "/tmp/alpha-project/brief.pdf",
        isStarred: false,
      });
    });
  });

  it("ignores the records panel and only copies on the file list", async () => {
    const dataTransfer = createFileDrop("/tmp/external/brief.pdf");
    renderWithProviders(<ProjectSidebar project={{ id: 1, name: "Alpha", rootPath: "/project" }}
      records={[]} documents={[]} onOpenProject={vi.fn()} />);
    const sidebar = screen.getByLabelText("项目导航侧边栏");
    fireEvent.dragEnter(sidebar, { dataTransfer });
    fireEvent.drop(sidebar, { dataTransfer });
    expect(screen.getByRole("tab", { name: "记录" })).toHaveAttribute("aria-selected", "true");
    expect(desktopApiMocks.fileCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    const list = screen.getByRole("region", { name: "项目文件列表" });
    fireEvent.dragEnter(list, { dataTransfer });
    expect(sidebar).toHaveAttribute("data-file-dragging");
    fireEvent.dragLeave(list, { dataTransfer });
    expect(sidebar).not.toHaveAttribute("data-file-dragging");
    fireEvent.dragEnter(list, { dataTransfer });
    fireEvent.drop(list, { dataTransfer });
    await waitFor(() => expect(desktopApiMocks.fileCommand).toHaveBeenCalledWith("file_drop_prepare", {
      binding: { workspaceId: "w", generation: "g" }, requestId: expect.any(String), sourceDisposition: "copy",
      sourcePath: "/tmp/external/brief.pdf", target: { kind: "copy_to", parentRelative:"",parentIdentity:"root",sourceStamp:"stamp", owner: 1, name: "brief.pdf" },
    }));
    expect(projectMindApiMocks.documentImport).not.toHaveBeenCalled();
  });

  it("shows add actions beside search and hides tab counts", async () => {
    const user = userEvent.setup();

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
        documents={[
          {
            id: 21,
            projectId: 1,
            name: "budget.xlsx",
            baseName: "budget",
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            managedPath: "/tmp/alpha-project/budget.xlsx",
            originalPath: "/original/budget.xlsx",
            historyDirPath: "/history/budget",
            isStarred: false,
            currentVersionNumber: 1,
            versionCount: 1,
            health: "normal",
            tags: [],
          },
        ]}
        onOpenProject={vi.fn()}
        onOpenRecord={vi.fn()}
        onCreateRecord={vi.fn()}
        onOpenDocument={vi.fn()}
      />,
    );

    expect(screen.getByRole("tab", { name: "记录" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "文件" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /记录 1/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /文件 1/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增记录" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "文件" }));
    expect(screen.getByRole("button", { name: "导入文件" })).toBeInTheDocument();
  });

  it("keeps the files tab across remounts and isolates file filters by project", async () => {
    const user = userEvent.setup();
    const projectOneDocument = buildDocument({
      tags: [{ id: 7, label: "预算", colorKey: "amber" }],
    });
    const renderProject = (projectId: number, documents: DocumentRecord[]) =>
      renderWithProviders(
        <ProjectSidebar
          project={{
            id: projectId,
            name: projectId === 1 ? "Alpha Project" : "Beta Project",
            rootPath: `/tmp/project-${projectId}`,
            isArchived: false,
          }}
          records={[]}
          documents={documents}
          onOpenProject={vi.fn()}
          onOpenRecord={vi.fn()}
          onCreateRecord={vi.fn()}
          onOpenDocument={vi.fn()}
        />,
      );

    const firstProject = renderProject(1, [projectOneDocument]);
    await user.click(screen.getByRole("tab", { name: "文件" }));
    await user.type(screen.getByLabelText("搜索文件"), "brief");
    await user.click(screen.getByRole("button", { name: "预算" }));

    expect(useUiStore.getState().projectFileFilters[1]).toEqual({
      query: "brief",
      tagId: 7,
    });

    firstProject.unmount();
    const secondProject = renderProject(2, [
      buildDocument({ id: 22, projectId: 2, name: "roadmap.pdf" }),
    ]);

    expect(screen.getByRole("tab", { name: "文件" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("搜索文件")).toHaveValue("");

    secondProject.unmount();
    renderProject(1, [projectOneDocument]);

    expect(screen.getByLabelText("搜索文件")).toHaveValue("brief");
    expect(useUiStore.getState().projectFileFilters[1]?.tagId).toBe(7);
  });
it("shows supported legacy documents without exposing their unsupported neighbours", async () => {
  renderWithProviders(<ProjectSidebar filesOnly resident project={{ id: 1, name: "Alpha", rootPath: "/project" }}
    documents={[
      buildDocument({ id: 1, name: "history.DOCX", baseName: "history.DOCX", managedPath: "/workspace/.project-mind/managed/history.DOCX" }),
      buildDocument({ id: 2, name: "image.png", baseName: "image.png" }),
      buildDocument({ id: 3, name: "recovery.asd", baseName: "recovery.asd" }),
      buildDocument({ id: 4, name: "~$history.docx", baseName: "~$history.docx" }),
    ]} onOpenProject={() => {}} />);
  expect(screen.getByText("history.DOCX")).toBeVisible();
  expect(screen.queryByText("image.png")).toBeNull();
  expect(screen.queryByText("recovery.asd")).toBeNull();
  expect(screen.queryByText("~$history.docx")).toBeNull();
});

});

function buildDocument(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: overrides.id ?? 21,
    projectId: overrides.projectId === undefined ? 1 : overrides.projectId,
    name: overrides.name ?? "brief.pdf",
    baseName: overrides.baseName ?? "brief.pdf",
    mimeType: overrides.mimeType ?? "application/pdf",
    managedPath: overrides.managedPath ?? "/tmp/alpha-project/brief.pdf",
    originalPath: overrides.originalPath ?? "/tmp/alpha-project/brief.pdf",
    historyDirPath: overrides.historyDirPath ?? "/tmp/alpha-project/.history/brief",
    isStarred: overrides.isStarred ?? false,
    currentVersionNumber: overrides.currentVersionNumber ?? 1,
    versionCount: overrides.versionCount ?? 1,
    health: overrides.health ?? "normal",
    tags: overrides.tags ?? [],
    createdAt: overrides.createdAt ?? "2026-04-06T08:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-04-06T08:00:00.000Z",
  };
}

function createFileDrop(path: string): DataTransfer {
  return {
    files: [{ path }] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
    types: ["Files"],
    getData: vi.fn(() => ""),
  } as unknown as DataTransfer;
}

it.each([1, null])("keeps flat File keyboard selection consistent with pointer selection (owner=%s)", owner => {
  closeFilePreview();
  const document = buildDocument({ projectId: owner });
  renderWithProviders(<ProjectSidebar filesOnly fileScope={{ workspaceRoot: "/tmp/workspace", projectId: owner, name: "Files", rootPath: "/files" }} documents={[document]} onOpenProject={() => undefined} />);
  const row = screen.getByRole("button", { name: /^brief.pdf/ });
  fireEvent.keyDown(row, { key: " ", ctrlKey: true });
  expect(row).toHaveAttribute("aria-pressed", "true");
  expect(useFilePreviewStore.getState().request).toBeNull();
  fireEvent.keyDown(row, { key: " ", ctrlKey: true });
  expect(row).toHaveAttribute("aria-pressed", "false");
  fireEvent.keyDown(row, { key: "Enter" });
  expect(row).toHaveAttribute("aria-pressed", "true");
});
