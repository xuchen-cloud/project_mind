import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fileViewPreferences } from "./file-view-state";
import { HomeProjectSidebar } from "./HomeProjectSidebar";
import { useLayoutMode } from "../../state/layout-mode";
import { createUiStoreState, useUiStore } from "../../state/ui-store";
import type { ProjectSidebarDocumentItem } from "../layout/ProjectSidebar";

const native = vi.hoisted(() => ({ file: vi.fn(), command: vi.fn(), listeners: [] as Array<(event: { payload: unknown }) => Promise<void>> }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onDragDropEvent: async (callback: (event: { payload: unknown }) => Promise<void>) => { native.listeners.push(callback); return () => {}; } }) }));
vi.mock("../../services/desktopApi", () => ({ desktopApi: { fileCommand: native.file, command: native.command } }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: async () => ({ workspaceId: "workspace", generation: "open-1" }) } }));
vi.mock("../../services/projectFileApi", () => ({ projectFileApi: { rescan: async () => ({ changed: false }), resolve: async () => ({ relativePath: "result.txt" }) } }));
vi.mock("../../services/projectDirectoryApi", () => ({ projectDirectoryApi: { list: async () => [] } }));
vi.mock("../../services/projectMindApi", () => ({ projectMindApi: { projectTagSettingsGet: async () => ({ tags: [] }), projectPageGet: async () => ({ projectDocuments: documents }) } }));
const inspect = vi.hoisted(() => vi.fn());
vi.mock("../../services/fileDropPlanApi", async original => ({ ...await original<typeof import("../../services/fileDropPlanApi")>(), inspectFileDrop: inspect }));
const documents: ProjectSidebarDocumentItem[] = [{ id: 41, projectId: 7, name: "result.txt", baseName: "result.txt", mimeType: "text/plain", managedPath: "/project/result.txt", originalPath: "", historyDirPath: "", isStarred: false, currentVersionNumber: 1, versionCount: 0, health: "normal", tags: [] }];
const hitTest = document.elementFromPoint;
beforeEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  useUiStore.setState(createUiStoreState());
  // Exercise the resident metadata rows; directory listing is independently mocked empty.
  fileViewPreferences.write(JSON.stringify(["/workspace", 7]), { tree: false });
  native.file.mockReset().mockImplementation(async command => command === "file_move_plan" ? [] : { intentId: "intent" });
  native.command.mockReset().mockImplementation(async (_command, args) => ({ apiVersion: 1, requestId: args.input.requestId, ok: true, data: null }));
  inspect.mockReset().mockImplementation(async (_binding, _owner, _parent, paths: string[]) => ({ parentIdentity: "root", entries: paths.map(sourcePath => ({ sourcePath, relativePath: "new.txt", directory: false, sourceStamp: "stamp", size: 1, modifiedMs: null, problem: null, conflict: null })) }));
});
afterEach(() => { Reflect.deleteProperty(window, "__TAURI_INTERNALS__"); Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hitTest }); });
async function setup(mode: "classic" | "modern") {
  useLayoutMode.setState({ mode });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/workspace" } });
  render(<QueryClientProvider client={client}><HomeProjectSidebar projectId={7} projectName="Project" workspaceRoot="/workspace" project={{ id: 7, name: "Project", rootPath: "/project" }} documents={documents} records={[]} selectedTagId={null} onTagChange={vi.fn()} onOpenProject={vi.fn()} onOpenWorkspace={vi.fn()} onOpenRecord={vi.fn()} onCreateRecord={vi.fn()} /></QueryClientProvider>);
  if (mode === "modern") await userEvent.click(screen.getByRole("tab", { name: "文件" }));
}
it.each(["classic", "modern"] as const)("routes external drops through the real %s file surface", async mode => {
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {} });
  await setup(mode);
  await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
  const destination = screen.getByText("复制到 Project 根目录");
  let hit: Element = document.querySelector("[data-file-selection-id='41']")!;
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => hit });
  expect(native.listeners.length).toBe(1);
  await act(async () => native.listeners[0]({ payload: { type: "over", position: { x: 20, y: 20 } } }));
  // Entering a real file row reveals the footer, then the explicit copy zone arms the drop.
  expect(destination.closest("[data-file-drop-sidebar]")).toHaveAttribute("data-file-dragging");
  hit = destination;
  await act(async () => native.listeners[0]({ payload: { type: "over", position: { x: 20, y: 20 } } }));
  await act(async () => native.listeners[0]({ payload: { type: "drop", paths: ["/source/new.txt"], position: { x: 20, y: 20 } } }));
  await waitFor(() => expect(inspect).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "workspace" }), 7, "", ["/source/new.txt"], false));
});
it.each(["classic", "modern"] as const)("keeps the %s file browser identity and routes internal pointer moves after layout switches", async mode => {
  await setup(mode);
  const row = document.querySelector<HTMLElement>('[data-file-selection-id="41"]')!;
  expect(row).toBeTruthy();
  act(() => useLayoutMode.setState({ mode: mode === "classic" ? "modern" : "classic" }));
  if (mode === "classic") await userEvent.click(screen.getByRole("tab", { name: "文件" }));
  act(() => useLayoutMode.setState({ mode }));
  expect(document.querySelector('[data-file-selection-id="41"]')).toBe(row);
  const destination = screen.getByText("移动到根目录");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => destination });
  for (const type of ["pointerdown", "pointermove", "pointerup"]) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: type === "pointerdown" ? 0 : 20 });
    Object.defineProperty(event, "pointerId", { value: 3 });
    fireEvent(type === "pointerdown" ? row : destination, event);
  }
  await waitFor(() => expect(native.file).toHaveBeenCalledWith("file_move_plan", expect.objectContaining({ owner: 7, parentRelative: "", sources: [expect.objectContaining({ documentId: 41, expectedVersionNumber: 1, sourceRelative: "result.txt" })] })));
});
