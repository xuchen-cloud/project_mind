import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { useDocumentImportFlow } from "./useDocumentImportFlow";
import { useFeedbackStore } from "../state/feedback-store";
const mocks = vi.hoisted(() => ({ import: vi.fn(), refresh: vi.fn() }));
vi.mock("../services/projectMindApi", () => ({ projectMindApi: { documentImport: mocks.import, projectTagSettingsGet: vi.fn(async () => ({ tags: [] })) } }));
vi.mock("../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: vi.fn(async () => ({ workspaceId: "w", generation: "g" })) } }));
vi.mock("../lib/workspace-operation", () => ({ withWorkspaceBinding: (_client: unknown, fn: (binding: unknown) => unknown) => fn({ workspaceId: "w", generation: "g" }) }));
vi.mock("./shared", () => ({ refreshAll: mocks.refresh }));
beforeEach(() => { mocks.import.mockReset(); mocks.refresh.mockReset().mockResolvedValue(undefined); useFeedbackStore.setState({ toasts: [] }); useFeedbackStore.getState().resetStatus(); });
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); const onDocumentsImported = vi.fn();
  const hook = renderHook(({ workspaceRoot }) => useDocumentImportFlow({ projectId: 7, workspaceRoot, onDocumentsImported }), { initialProps: { workspaceRoot: "/a" }, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  return { ...hook, onDocumentsImported };
}
it("keeps successes and refreshes once after partial failure, identifying uncertain files", async () => {
  const document = { id: 1, name: "good.md" };
  mocks.import.mockImplementation(async ({ sourcePath }) => { if (sourcePath.includes("bad")) throw new Error("connection lost"); return document; });
  const { result, onDocumentsImported } = setup(); await waitFor(() => expect(result.current.projectTagSettingsQuery.isSuccess).toBe(true));
  let documents: unknown; await act(async () => { documents = await result.current.requestImportPaths(["/good.md", "/bad.md"]); });
  expect(documents).toEqual([document]); expect(mocks.refresh).toHaveBeenCalledTimes(1); expect(onDocumentsImported).toHaveBeenCalledWith([document]);
  expect(useFeedbackStore.getState().status).toMatchObject({ tone: "warning", message: "已导入 1 个文件，1 个需要确认" });
  const toast = useFeedbackStore.getState().toasts[0]; expect(toast.detail).toContain("bad.md"); expect(toast.detail).toContain("connection lost"); expect(toast.action).toBeUndefined();
});
it("reports refresh failure separately and still delivers successful documents", async () => {
  mocks.import.mockResolvedValue({ id: 1, name: "good.md" }); mocks.refresh.mockRejectedValue(new Error("refresh broken"));
  const { result, onDocumentsImported } = setup(); await waitFor(() => expect(result.current.projectTagSettingsQuery.isSuccess).toBe(true));
  await act(async () => { await result.current.requestImportPaths(["/good.md"]); });
  expect(onDocumentsImported).toHaveBeenCalledTimes(1); expect(useFeedbackStore.getState().toasts[0].title).toBe("文件已导入，列表刷新失败");
});
it("does not notify, refresh or callback into a switched workspace", async () => {
  let resolve!: (value: unknown) => void; mocks.import.mockReturnValue(new Promise(done => { resolve = done; }));
  const { result, rerender, onDocumentsImported } = setup(); await waitFor(() => expect(result.current.projectTagSettingsQuery.isSuccess).toBe(true));
  let pending!: Promise<unknown>; act(() => { pending = result.current.requestImportPaths(["/good.md"]); });
  await waitFor(() => expect(mocks.import).toHaveBeenCalled()); rerender({ workspaceRoot: "/b" });
  await act(async () => { resolve({ id: 1, name: "good.md" }); await pending; });
  expect(mocks.refresh).not.toHaveBeenCalled(); expect(onDocumentsImported).not.toHaveBeenCalled(); expect(useFeedbackStore.getState().toasts).toHaveLength(0);
});
it("waits for every selected file and reports all failures without refreshing an empty result", async () => {
  let reject!: (reason: unknown) => void;
  mocks.import.mockImplementation(({ sourcePath }) => sourcePath === "/slow.md" ? new Promise((_resolve, fail) => { reject = fail; }) : Promise.reject(new Error("first failure")));
  const { result, onDocumentsImported } = setup(); await waitFor(() => expect(result.current.projectTagSettingsQuery.isSuccess).toBe(true));
  let pending!: Promise<unknown>; act(() => { pending = result.current.requestImportPaths(["/fast.md", "/slow.md"]); });
  await waitFor(() => expect(mocks.import).toHaveBeenCalledTimes(2)); expect(useFeedbackStore.getState().toasts).toHaveLength(0);
  await act(async () => { reject(new Error("second failure")); expect(await pending).toEqual([]); });
  expect(useFeedbackStore.getState().toasts.map(toast => toast.detail)).toEqual([expect.stringContaining("fast.md：first failure"), expect.stringContaining("slow.md：second failure")]);
  expect(mocks.refresh).not.toHaveBeenCalled(); expect(onDocumentsImported).not.toHaveBeenCalled();
});
it("suppresses callbacks and refresh error feedback when switching during refresh", async () => {
  mocks.import.mockResolvedValue({ id: 1, name: "good.md" }); let reject!: (reason: unknown) => void;
  mocks.refresh.mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
  const { result, rerender, onDocumentsImported } = setup(); await waitFor(() => expect(result.current.projectTagSettingsQuery.isSuccess).toBe(true));
  let pending!: Promise<unknown>; act(() => { pending = result.current.requestImportPaths(["/good.md"]); });
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled()); rerender({ workspaceRoot: "/b" });
  await act(async () => { reject(new Error("refresh broken")); await pending; });
  expect(onDocumentsImported).not.toHaveBeenCalled(); expect(useFeedbackStore.getState().toasts).toHaveLength(0);
});
