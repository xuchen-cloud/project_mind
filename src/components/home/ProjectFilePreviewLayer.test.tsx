import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ProjectFilePreviewLayer } from "./ProjectFilePreviewLayer";
import { openProjectFilePreview, useProjectFileNavigation } from "../../lib/project-file-navigation";
import { projectDirectoryApi } from "../../services/projectDirectoryApi";
import { fileWorkingApi } from "../../services/fileWorkingApi";
import { projectFileApi } from "../../services/projectFileApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { fileDocumentApi } from "../../services/fileDocumentApi";
import { openProjectContent, PROJECT_CONTENT_OPEN_EVENT } from "../../services/projectContentApi";
import { getContentLayout } from "../../lib/project-content-layout";
import { useAgentPanelStore } from "../../state/agent-panel-store";
import { useProjectContentStore } from "../../state/project-content-store";
import type { AgentSourceRef } from "../../lib/agent-types";
vi.mock("../../services/projectDirectoryApi", () => ({ projectDirectoryApi: { resolveReference: vi.fn(), preview: vi.fn(), open: vi.fn() } }));
vi.mock("../../services/projectFileApi", () => ({ projectFileApi: { register: vi.fn(), resolve: vi.fn(), reconcile: vi.fn(), checkLocation: vi.fn(), readBytes: vi.fn() } }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: vi.fn() } }));
vi.mock("../../services/fileDocumentApi", () => ({ fileDocumentApi: { versionsList: vi.fn() } }));
vi.mock("../../services/fileWorkingApi", () => ({ fileWorkingApi: { recoveryRead: vi.fn() } }));
const binding = { workspaceId: "fixture-workspace", generation: "open-1" };
const scope = { workspaceId: binding.workspaceId, projectId: 7 };
const object = { workspaceId: binding.workspaceId, scope: { kind: "project" as const, projectId: 7 }, kind: "file" as const, id: "51" };
const registered = { object, relativePath: "notes/context.txt", name: "context.txt", versionNumber: 3, contentHash: "sha256:current", state: "ready" as const, reason: null };
const layout = () => getContentLayout(useProjectContentStore.getState(), scope);
beforeEach(() => {
  useAgentPanelStore.getState().clearWorkspace();useAgentPanelStore.getState().bindWorkspace("/tmp/workspace");
  vi.resetAllMocks(); useProjectFileNavigation.setState({ request: null, revisions: {} }); useProjectContentStore.setState({ layouts: {} });
  vi.mocked(recordDocumentApi.bindingGet).mockResolvedValue(binding);
  vi.mocked(projectDirectoryApi.resolveReference).mockResolvedValue("notes/context.txt");
  vi.mocked(projectFileApi.register).mockResolvedValue(registered);
  vi.mocked(projectFileApi.checkLocation).mockImplementation(async (_b,_o,relativePath) => ({relativePath,sameContent:true,stamp:"checked",bytes:123,modifiedAtMs:null}));
  vi.mocked(fileWorkingApi.recoveryRead).mockRejectedValue({code:"NOT_FOUND"});
  vi.mocked(fileDocumentApi.versionsList).mockResolvedValue({ object, currentVersionNumber: 3, currentContentHash: registered.contentHash,
    versions: [{ id: "version-3", versionNumber: 3, name: "context.txt", createdAt: "now", contentHash: registered.contentHash, isCurrent: true }], nextCursor: null });
});
it("resolves and registers an assistant absolute link before revealing a unified File Tab", async () => {
  const revealed = vi.fn(); window.addEventListener(PROJECT_CONTENT_OPEN_EVENT, revealed);
  try {
    render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
    act(() => openProjectFilePreview(7, "/actual/project/notes/context.txt", 3));
    await waitFor(() => expect(revealed).toHaveBeenCalledOnce());
    expect(projectDirectoryApi.resolveReference).toHaveBeenCalledWith(7, "/actual/project/notes/context.txt");
    expect(projectFileApi.register).toHaveBeenCalledWith(binding, 7, "notes/context.txt");
    expect(fileDocumentApi.versionsList).toHaveBeenCalledWith(binding, { object, limit: 1 });
    expect(layout().tabs).toHaveLength(1); expect(layout().tabs[0]).toMatchObject({ object: { kind: "file", id: 51 }, view: { line: 3 } });
    expect((revealed.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ scope, tabId: layout().tabs[0].id });
    expect(projectDirectoryApi.preview).not.toHaveBeenCalled(); expect(screen.queryByRole("dialog")).toBeNull();
    expect(useProjectFileNavigation.getState().request).toBeNull();
  } finally { window.removeEventListener(PROJECT_CONTENT_OPEN_EVENT, revealed); }
});
it("discards a path resolution from the previous project before registering or revealing its file", async () => {
  let resolve!: (path: string) => void;
  vi.mocked(projectDirectoryApi.resolveReference).mockImplementation(() => new Promise(done => { resolve = done; }));
  const view = render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "notes/context.txt")); await waitFor(() => expect(resolve).toBeTypeOf("function"));
  view.rerender(<ProjectFilePreviewLayer currentProjectId={8} workspaceRoot="/tmp/workspace" />);
  await act(async () => resolve("old-project-secret.txt"));
  expect(projectFileApi.register).not.toHaveBeenCalled(); expect(fileDocumentApi.versionsList).not.toHaveBeenCalled();
  expect(layout().tabs).toHaveLength(0); expect(screen.queryByRole("dialog")).toBeNull(); expect(useProjectFileNavigation.getState().request).toBeNull();
});
it("surfaces refusal for outside links while preserving the request for explicit dismissal", async () => {
  vi.mocked(projectDirectoryApi.resolveReference).mockRejectedValue(new Error("文件引用位于当前项目目录之外"));
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "/outside/secret.txt"));
  expect(await screen.findByRole("alert")).toHaveTextContent("当前项目目录之外");
  expect(projectFileApi.register).not.toHaveBeenCalled(); expect(layout().tabs).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" })); expect(useProjectFileNavigation.getState().request).toBeNull();
});
it("locates the same pinned File Tab from an assistant path without inventing history or moving it", async () => {
  const first = await openProjectContent({ workspaceRoot: "/tmp/workspace", projectId: 7, object: { kind: "file", id: 51, title: "context.txt" }, view: { versionNumber: 1, line: 20 } });
  useProjectContentStore.getState().split(scope);
  useProjectContentStore.getState().focus(scope, "left");
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "notes/context.txt", 4));
  await waitFor(() => expect(useProjectFileNavigation.getState().request).toBeNull());
  expect(layout().tabs).toHaveLength(1); expect(layout().tabs[0]).toMatchObject({ id: first.tabId, view: { versionNumber: 1, line: 4 } });
  expect(layout().panes.find(pane => pane.id === "right")?.selectedTabId).toBe(first.tabId); expect(layout().focusedPaneId).toBe("right");
});
it("retains an explicit unavailable identity and never creates a substitute File Tab", async () => {
  vi.mocked(projectFileApi.register).mockResolvedValue({ ...registered, state: "unavailable", reason: "暂时无法读取" });
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "notes/context.txt"));
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法读取");
  expect(fileDocumentApi.versionsList).not.toHaveBeenCalled(); expect(layout().tabs).toHaveLength(0);
});
it("rejects a completed registration when its Workspace generation has expired", async () => {
  let resolve!: (file: typeof registered) => void;
  vi.mocked(projectFileApi.register).mockImplementation(() => new Promise(done => { resolve = done; }));
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "notes/context.txt")); await waitFor(() => expect(resolve).toBeTypeOf("function"));
  vi.mocked(recordDocumentApi.bindingGet).mockResolvedValue({ ...binding, generation: "open-2" });
  await act(async () => resolve(registered));
  expect(await screen.findByRole("alert")).toHaveTextContent("工作区已切换"); expect(layout().tabs).toHaveLength(0);
});
it("opens a Session-origin file in the existing single pane without creating a split", async () => {
  useProjectContentStore.getState().open(scope, { kind: "session", id: "origin-session", title: "来源会话" });
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "notes/context.txt", 3, "origin-session"));
  await waitFor(() => expect(useProjectFileNavigation.getState().request).toBeNull());
  expect(layout().panes).toHaveLength(1); expect(layout().tabs).toHaveLength(2);
  const file = layout().tabs.find(tab => tab.object.kind === "file")!;
  expect(layout().panes[0].selectedTabId).toBe(file.id); expect(file.view).toEqual({ line: 3 });
});
it("opens a new Session-origin file in the other existing pane even when the origin pane has focus", async () => {
  useProjectContentStore.getState().open(scope, { kind: "session", id: "origin-session", title: "来源会话" });
  useProjectContentStore.getState().open(scope, { kind: "record", id: 9, title: "记录" });
  useProjectContentStore.getState().split(scope); useProjectContentStore.getState().focus(scope, "left");
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "notes/context.txt", 3, "origin-session"));
  await waitFor(() => expect(useProjectFileNavigation.getState().request).toBeNull());
  const file = layout().tabs.find(tab => tab.object.kind === "file")!;
  const left = layout().panes.find(pane => pane.id === "left")!; const right = layout().panes.find(pane => pane.id === "right")!;
  expect(layout().panes).toHaveLength(2); expect(right.selectedTabId).toBe(file.id);
  expect(layout().tabs.find(tab => tab.id === left.selectedTabId)?.object.id).toBe("origin-session");
});
it("focuses an already-open pinned File without moving it out of the origin Session pane", async () => {
  const file = await openProjectContent({ workspaceRoot: "/tmp/workspace", projectId: 7, object: { kind: "file", id: 51, title: "context.txt" }, view: { versionNumber: 1, line: 20 } });
  const originId = useProjectContentStore.getState().open(scope, { kind: "session", id: "origin-session", title: "来源会话" });
  useProjectContentStore.getState().split(scope); useProjectContentStore.getState().move(scope, file.tabId, "right");
  useProjectContentStore.getState().focus(scope, "left"); useProjectContentStore.getState().open(scope, { kind: "record", id: 9, title: "记录" });
  useProjectContentStore.getState().select(scope, "right", originId);
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "notes/context.txt", 5, "origin-session"));
  await waitFor(() => expect(useProjectFileNavigation.getState().request).toBeNull());
  expect(layout().tabs.filter(tab => tab.object.kind === "file")).toEqual([expect.objectContaining({ id: file.tabId, view: { versionNumber: 1, line: 5 } })]);
  expect(layout().panes.find(pane => pane.id === "right")?.selectedTabId).toBe(file.tabId);
  expect(layout().panes.find(pane => pane.id === "left")?.tabIds).not.toContain(file.tabId);
  expect(layout().focusedPaneId).toBe("right");
});

const fixedSource: AgentSourceRef = {
  object, revision: "sha256:cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4",
  fileVersion: 2, recordVersion: null, blockId: null,
  locator: { kind: "line", start: 4, end: 6 }, title: "old-name.txt", excerpt: "old",
};
it("opens a fixed reference after its old path was renamed using exact historical bytes in the same File Tab", async () => {
  const first = await openProjectContent({ workspaceRoot: "/tmp/workspace", projectId: 7,
    object: { kind: "file", id: 51, title: "renamed.txt" }, view: { versionNumber: 3 } });
  useProjectContentStore.getState().split(scope);
  useProjectContentStore.getState().focus(scope, "left");
  // The old path is gone; resolving it would refuse the request. Fixed evidence uses identity instead.
  vi.mocked(projectDirectoryApi.resolveReference).mockRejectedValue(new Error("旧路径已改名"));
  vi.mocked(projectFileApi.readBytes).mockResolvedValue({ object, versionNumber: 2,
    contentHash: fixedSource.revision, name: "old-name.txt", mime: "text/plain", byteLength: 3, base64: btoa("old") });
  const revealed = vi.fn(); window.addEventListener(PROJECT_CONTENT_OPEN_EVENT, revealed);
  try {
    render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
    act(() => openProjectFilePreview(7, "obsolete/old-name.txt", 99, undefined, fixedSource));
    await waitFor(() => expect(useProjectFileNavigation.getState().request).toBeNull());
    expect(projectFileApi.readBytes).toHaveBeenCalledExactlyOnceWith(binding,
      { object, versionNumber: 2, expectedContentHash: fixedSource.revision });
    expect(projectDirectoryApi.resolveReference).not.toHaveBeenCalled();
    expect(projectFileApi.register).not.toHaveBeenCalled();
    expect(layout().tabs).toEqual([expect.objectContaining({ id: first.tabId, view: expect.objectContaining({ versionNumber: 2, line: 4, sourceLocator: fixedSource.locator }) })]);
    expect(layout().panes.find(pane => pane.id === "right")?.selectedTabId).toBe(first.tabId);
    expect(layout().focusedPaneId).toBe("right");
    expect(revealed).toHaveBeenCalledOnce();
    expect((revealed.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tabId: first.tabId, view: expect.objectContaining({ versionNumber: 2, line: 4, sourceLocator: fixedSource.locator }) });
  } finally { window.removeEventListener(PROJECT_CONTENT_OPEN_EVENT, revealed); }
});
it("refuses a missing fixed snapshot without falling back to the current path or revealing another File", async () => {
  const first = await openProjectContent({ workspaceRoot: "/tmp/workspace", projectId: 7,
    object: { kind: "file", id: 51, title: "current.txt" }, view: { versionNumber: 3, line: 10 } });
  vi.mocked(fileDocumentApi.versionsList).mockClear();
  vi.mocked(projectFileApi.readBytes).mockRejectedValue(new Error("历史文件快照已缺失"));
  const revealed = vi.fn(); window.addEventListener(PROJECT_CONTENT_OPEN_EVENT, revealed);
  try {
    render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
    act(() => openProjectFilePreview(7, "notes/context.txt", undefined, undefined, fixedSource));
    expect(await screen.findByRole("alert")).toHaveTextContent("历史文件快照已缺失");
    expect(projectFileApi.readBytes).toHaveBeenCalledExactlyOnceWith(binding,
      { object, versionNumber: 2, expectedContentHash: fixedSource.revision });
    expect(projectDirectoryApi.resolveReference).not.toHaveBeenCalled();
    expect(projectFileApi.register).not.toHaveBeenCalled();
    expect(fileDocumentApi.versionsList).not.toHaveBeenCalled();
    expect(revealed).not.toHaveBeenCalled();
    expect(layout().tabs).toEqual([expect.objectContaining({ id: first.tabId, view: { versionNumber: 3, line: 10 } })]);
    expect(useProjectFileNavigation.getState().request?.sourceRef).toEqual(fixedSource);
  } finally { window.removeEventListener(PROJECT_CONTENT_OPEN_EVENT, revealed); }
});

it("opens a Workspace Session cwd path through the shared File Tab without reading a Project", async () => {
  const ownObject = { workspaceId: binding.workspaceId, scope: { kind: "workspace" as const }, kind: "file" as const, id: "72" };
  vi.mocked(projectDirectoryApi.resolveReference).mockResolvedValue("workspace.txt");
  vi.mocked(projectFileApi.register).mockResolvedValue({ ...registered, object: ownObject, name: "workspace.txt", relativePath: "workspace.txt" });
  vi.mocked(fileDocumentApi.versionsList).mockResolvedValue({ object: ownObject, currentVersionNumber: 1, currentContentHash: "sha256:current",
    versions: [{ id: "version-1", versionNumber: 1, name: "workspace.txt", createdAt: "now", contentHash: "sha256:current", isCurrent: true }], nextCursor: null });
  render(<ProjectFilePreviewLayer currentProjectId={null} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(null, "files/workspace.txt", undefined, "workspace-session"));
  await waitFor(() => expect(getContentLayout(useProjectContentStore.getState(), { workspaceId: binding.workspaceId, projectId: null }).tabs).toHaveLength(1));
  expect(projectDirectoryApi.resolveReference).toHaveBeenCalledWith(null, "workspace.txt");
  expect(projectFileApi.register).toHaveBeenCalledWith(binding, null, "workspace.txt");
  expect(layout().tabs).toHaveLength(0);
});


it("opens a Workspace Session's explicit Project reference in its real Project layout", async () => {
  vi.mocked(projectFileApi.readBytes).mockResolvedValue({ object, versionNumber: 2,
    contentHash: fixedSource.revision, name: "project-file.txt", mime: "text/plain", byteLength: 3, base64: btoa("old") });
  const revealed = vi.fn(); window.addEventListener(PROJECT_CONTENT_OPEN_EVENT, revealed);
  try {
    render(<ProjectFilePreviewLayer currentProjectId={null} workspaceRoot="/tmp/workspace" />);
    act(() => openProjectFilePreview(null, "obsolete/project-file.txt", undefined, "workspace-session", fixedSource));
    await waitFor(() => expect(revealed).toHaveBeenCalledOnce());
    expect(projectFileApi.readBytes).toHaveBeenCalledExactlyOnceWith(binding,
      { object, versionNumber: 2, expectedContentHash: fixedSource.revision });
    expect((revealed.mock.calls[0][0] as CustomEvent).detail.scope).toEqual(scope);
    expect(layout().tabs).toEqual([expect.objectContaining({ object: expect.objectContaining({ kind: "file", id: 51 }) })]);
    expect(getContentLayout(useProjectContentStore.getState(), { workspaceId: binding.workspaceId, projectId: null }).tabs).toHaveLength(0);
    expect(projectDirectoryApi.resolveReference).not.toHaveBeenCalled();
    expect(projectFileApi.register).not.toHaveBeenCalled();
  } finally { window.removeEventListener(PROJECT_CONTENT_OPEN_EVENT, revealed); }
});

it("refuses a foreign Project fixed reference from a Project Session before reading bytes", async () => {
  const foreignSource = { ...fixedSource, object: { ...object, scope: { kind: "project" as const, projectId: 8 } } };
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "foreign.txt", undefined, "project-session", foreignSource));
  expect(await screen.findByRole("alert")).toHaveTextContent("文件引用不属于当前范围");
  expect(projectFileApi.readBytes).not.toHaveBeenCalled();
  expect(layout().tabs).toHaveLength(0);
});

it("offers explicit identity confirmation for a renamed path without opening automatically", async () => {
  vi.mocked(projectDirectoryApi.resolveReference).mockResolvedValue("notes/renamed.txt");
  vi.mocked(projectFileApi.register).mockResolvedValue({ ...registered, state: "ambiguous", reason: "ambiguous physical identity" });
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...registered, state: "missing" });
  render(<QueryClientProvider client={new QueryClient()}><ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" /></QueryClientProvider>);
  act(() => openProjectFilePreview(7, "notes/renamed.txt"));
  expect(await screen.findByText("文件内容相同")).toBeInTheDocument();
  expect(screen.getByText(registered.relativePath)).toBeVisible();
  expect(screen.queryByRole("button", { name: "在本地打开当前文件" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "文件位置" })).not.toBeInTheDocument();
  expect(await screen.findByText("notes/renamed.txt")).toBeInTheDocument();
  expect(layout().tabs).toHaveLength(0);
});

async function renamedCandidate() {
  vi.mocked(projectDirectoryApi.resolveReference).mockResolvedValue("notes/renamed.txt");
  vi.mocked(projectFileApi.register).mockResolvedValue({ ...registered, state: "ambiguous", reason: "physical identity ambiguous" });
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...registered, state: "missing" });
  const view = render(<QueryClientProvider client={new QueryClient()}><ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" /></QueryClientProvider>);
  act(() => openProjectFilePreview(7, "notes/renamed.txt"));
  await screen.findByText("notes/renamed.txt");
  return view;
}
it("opens the original File only after confirming its renamed location", async () => {
  vi.mocked(projectFileApi.reconcile).mockResolvedValue({ ...registered, relativePath: "notes/renamed.txt" });
  await renamedCandidate();
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  await waitFor(() => expect(useProjectFileNavigation.getState().request).toBeNull());
  expect(projectFileApi.reconcile).toHaveBeenCalledWith(binding, object, "notes/renamed.txt", 3, registered.contentHash, "location", "checked");
  expect(layout().tabs).toEqual([expect.objectContaining({ object: expect.objectContaining({ id: 51 }) })]);
});
it("cancels a candidate without reconciling or opening it", async () => {
  await renamedCandidate();
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" }));
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
  expect(layout().tabs).toHaveLength(0);
});
it("does not open after cancellation while confirmation is pending", async () => {
  let complete!: (file: typeof registered) => void;
  vi.mocked(projectFileApi.reconcile).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  await renamedCandidate();
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  await waitFor(() => expect(complete).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" }));
  await act(async () => complete(registered));
  expect(layout().tabs).toHaveLength(0);
});

it("aborts the recovered open when dismissed while version lookup is pending", async () => {
  vi.mocked(projectFileApi.reconcile).mockResolvedValue(registered);
  const versions = await fileDocumentApi.versionsList(binding, { object, limit: 1 });
  let complete!: (result: typeof versions) => void;
  vi.mocked(fileDocumentApi.versionsList).mockClear();
  vi.mocked(fileDocumentApi.versionsList).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  await renamedCandidate();
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  await waitFor(() => expect(complete).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" }));
  await act(async () => complete(versions));
  expect(layout().tabs).toHaveLength(0);
});

it("rejects a rename candidate from a previous opening of the same workspace before resolving", async () => {
  vi.mocked(recordDocumentApi.bindingGet).mockResolvedValueOnce(binding).mockResolvedValue({ ...binding, generation: "open-2" });
  vi.mocked(projectDirectoryApi.resolveReference).mockResolvedValue("notes/renamed.txt");
  vi.mocked(projectFileApi.register).mockResolvedValue({ ...registered, state: "ambiguous" });
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...registered, state: "missing" });
  render(<QueryClientProvider client={new QueryClient()}><ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" /></QueryClientProvider>);
  act(() => openProjectFilePreview(7, "notes/renamed.txt"));
  expect(await screen.findByRole("alert")).toHaveTextContent("工作区");
  expect(projectFileApi.resolve).not.toHaveBeenCalled();
  expect(layout().tabs).toHaveLength(0);
});

it("asks before attaching a new occupant of a confirmed missing path to the old history", async () => {
  vi.mocked(projectFileApi.register).mockResolvedValue({ ...registered, state: "missing" });
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...registered, state: "missing" });
  render(<QueryClientProvider client={new QueryClient()}><ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" /></QueryClientProvider>);
  act(() => openProjectFilePreview(7, registered.relativePath));
  expect(await screen.findByText("文件内容相同")).toBeVisible();
  expect(screen.getByText(registered.relativePath)).toBeVisible();
  expect(screen.queryByRole("button", { name: "保存为新版本" })).toBeNull();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
  expect(layout().tabs).toHaveLength(0);
});

it("can retry a failed path lookup from the same dialog", async () => {
  vi.mocked(projectDirectoryApi.resolveReference).mockRejectedValueOnce(new Error("暂时离线"));
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, "notes/context.txt"));
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时离线");
  fireEvent.click(screen.getByRole("button", { name: "重试打开" }));
  await waitFor(() => expect(layout().tabs).toHaveLength(1));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("offers a closable recovery action for a conflicted file at its current path", async () => {
  vi.mocked(fileWorkingApi.recoveryRead).mockResolvedValue({object,name:"context.txt",pendingArchive:true,base64:"",revision:2,archivedVersionNumber:3,contentHash:"hash"});
  vi.mocked(projectFileApi.register).mockResolvedValue({ ...registered, state:"ambiguous", reason:"工作副本与外部文件冲突" });
  render(<ProjectFilePreviewLayer currentProjectId={7} workspaceRoot="/tmp/workspace" />);
  act(() => openProjectFilePreview(7, registered.relativePath));
  expect(await screen.findByRole("button", {name:"保留两份"})).toBeEnabled();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(projectFileApi.checkLocation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(layout().tabs).toHaveLength(0);
});
