import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useFeedbackStore } from "../../state/feedback-store";
import { FileStoragePreview } from "./FileStoragePreview";
import { desktopApi } from "../../services/desktopApi";
import { recordDocumentApi } from "../../services/recordDocumentApi";
vi.mock("../../services/desktopApi", () => ({ desktopApi: { fileCommand: vi.fn(), openFolder: vi.fn() } }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: vi.fn() } }));
const binding = { workspaceId: "w", generation: "g" };
const report = { documentCount: 3, versionCount: 8, originalBytes: 1024, historyBytes: 2048, workingBytes: 512, missingCount: 1, unavailableCount: 2, sharedCount: 1, currentCount: 3, importantCount: 2, namedCount: 2, referencedCount: 4, recoveryCount: 1, otherCount: 1 };
const props = { workspaceRoot: "/workspace", projectId: 7, navigationBinding: binding };
beforeEach(() => { useFeedbackStore.setState({ toasts: [] }); vi.resetAllMocks(); vi.mocked(recordDocumentApi.bindingGet).mockResolvedValue(binding); vi.mocked(desktopApi.fileCommand).mockResolvedValue(report); });
it("loads only after opening and explains bounded byte accounting and overlapping retention", async () => {
  render(<FileStoragePreview {...props} />);
  expect(desktopApi.fileCommand).not.toHaveBeenCalled(); expect(recordDocumentApi.bindingGet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "更多文件操作" })); fireEvent.click(screen.getByRole("menuitem", { name: "存储空间" }));
  await screen.findByText("1 KiB");
  expect(desktopApi.fileCommand).toHaveBeenCalledWith("file_storage_preview", { binding, owner: 7 });
  expect(screen.getByText(/同一物理文件只计算一次，优先计入原件/)).toBeInTheDocument();
  expect(screen.getByText(/保护原因可重叠/)).toBeInTheDocument();
  expect(screen.getByText(/其他版本同样保留/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /清理|释放|删除/ })).toBeNull();
});
it("supports failure, retry, refresh and Workspace owner", async () => {
  vi.mocked(desktopApi.fileCommand).mockRejectedValueOnce({ message: "统计暂不可用" });
  render(<FileStoragePreview {...props} projectId={null} />);
  fireEvent.click(screen.getByRole("button", { name: "更多文件操作" })); fireEvent.click(screen.getByRole("menuitem", { name: "存储空间" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("统计暂不可用");
  fireEvent.click(screen.getByRole("button", { name: "重试统计" })); await screen.findByText("1 KiB");
  expect(desktopApi.fileCommand).toHaveBeenLastCalledWith("file_storage_preview", { binding, owner: null });
  fireEvent.click(screen.getByRole("button", { name: "刷新统计" }));
  await waitFor(() => expect(desktopApi.fileCommand).toHaveBeenCalledTimes(3));
});
it("ignores a late closed request and reopens with a fresh request", async () => {
  let done!: (result: typeof report) => void;
  vi.mocked(desktopApi.fileCommand).mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  render(<FileStoragePreview {...props} />); fireEvent.click(screen.getByRole("button", { name: "更多文件操作" })); fireEvent.click(screen.getByRole("menuitem", { name: "存储空间" }));
  await waitFor(() => expect(done).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  await act(async () => done({ ...report, originalBytes: 999 }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "更多文件操作" })); fireEvent.click(screen.getByRole("menuitem", { name: "存储空间" })); await screen.findByText("1 KiB");
});
it("closes on project or binding changes without reusing the old report", async () => {
  const view=render(<FileStoragePreview {...props} />);fireEvent.click(screen.getByRole("button", { name: "更多文件操作" })); fireEvent.click(screen.getByRole("menuitem", { name: "存储空间" }));await screen.findByText("1 KiB");
  view.rerender(<FileStoragePreview {...props} projectId={8} />);expect(screen.queryByRole("dialog")).toBeNull();
  expect(desktopApi.fileCommand).toHaveBeenCalledTimes(1);
  view.rerender(<FileStoragePreview {...props} navigationBinding={{ ...binding, generation:"next" }} />);fireEvent.click(screen.getByRole("button", { name:"更多文件操作" })); fireEvent.click(screen.getByRole("menuitem", {name:"存储空间"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("工作区已切换");expect(desktopApi.fileCommand).toHaveBeenCalledTimes(1);
});
it("discards a report when the binding changes during the command", async () => {
  vi.mocked(recordDocumentApi.bindingGet).mockResolvedValueOnce(binding).mockResolvedValue({ ...binding,generation:"next" });
  render(<FileStoragePreview {...props} />);fireEvent.click(screen.getByRole("button", { name:"更多文件操作" })); fireEvent.click(screen.getByRole("menuitem", {name:"存储空间"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("工作区已切换");expect(screen.queryByText("1 KiB")).toBeNull();
});

it("requires an open workspace and does not dispatch after closing during binding lookup", async () => {
  const unavailable=render(<FileStoragePreview projectId={null} />);
  fireEvent.click(screen.getByRole("button", {name:"更多文件操作"})); expect(screen.getByRole("menuitem", {name:"存储空间"})).toBeDisabled();unavailable.unmount();
  let resolve!: (value: typeof binding) => void;
  vi.mocked(recordDocumentApi.bindingGet).mockImplementationOnce(() => new Promise(done => {resolve=done;}));
  render(<FileStoragePreview {...props} />);fireEvent.click(screen.getByRole("button", { name:"更多文件操作" })); fireEvent.click(screen.getByRole("menuitem", {name:"存储空间"}));
  fireEvent.click(screen.getByRole("button", { name:"关闭" }));await act(async()=>resolve(binding));
  expect(desktopApi.fileCommand).not.toHaveBeenCalled();
});

it("lets keyboard users scroll statistics and return to the trigger with Escape", async () => {
  render(<FileStoragePreview {...props} />);
  const trigger = screen.getByRole("button", { name: "更多文件操作" });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", {name:"存储空间"}));
  await screen.findByText("1 KiB");
  const viewport = screen.getByRole("region", { name: "文件空间与版本保留统计" });
  expect(viewport).toHaveAttribute("tabindex", "0");
  viewport.focus();
  fireEvent.keyDown(viewport, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("escapes the heading's icon-only button styles and restores keyboard focus", () => {
  render(<div className="home-side__heading project-files__heading"><FileStoragePreview {...props} /></div>);
  const trigger = screen.getByRole("button", { name: "更多文件操作" });
  fireEvent.click(trigger);
  const menu = screen.getByRole("menu");
  expect(menu.closest(".project-files__heading")).toBeNull();
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
});

it.each(["/project", "C:\\工作区\\项目"])("opens the current file folder itself and allows retrying a dismissible error (%s)", async rootPath => {
  vi.mocked(desktopApi.openFolder).mockRejectedValueOnce(new Error("ENOENT")).mockResolvedValueOnce(undefined);
  render(<FileStoragePreview {...props} rootPath={rootPath} />);
  fireEvent.click(screen.getByRole("button", {name:"更多文件操作"}));
  fireEvent.click(screen.getByRole("menuitem", {name:"打开文件夹"}));
  await waitFor(() => expect(useFeedbackStore.getState().toasts).toHaveLength(1));
  expect(desktopApi.openFolder).toHaveBeenCalledWith(rootPath);
  const toast = useFeedbackStore.getState().toasts[0];
  expect(toast).toMatchObject({title:"无法打开文件夹", detail:expect.stringContaining("检查文件夹"), action:{label:"重试"}});
  await act(async () => toast.action!.onClick());
  expect(desktopApi.openFolder).toHaveBeenCalledTimes(2);
  act(() => useFeedbackStore.getState().dismissToast(toast.id));
  expect(useFeedbackStore.getState().toasts).toHaveLength(0);
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("does not open a retired scope through an old retry action", async () => {
  vi.mocked(desktopApi.openFolder).mockRejectedValueOnce(new Error("ENOENT"));
  const view = render(<FileStoragePreview {...props} rootPath="/old" />);
  fireEvent.click(screen.getByRole("button", {name:"更多文件操作"}));
  fireEvent.click(screen.getByRole("menuitem", {name:"打开文件夹"}));
  await waitFor(() => expect(useFeedbackStore.getState().toasts).toHaveLength(1));
  const toast = useFeedbackStore.getState().toasts[0];
  view.rerender(<FileStoragePreview {...props} rootPath="/new" />);
  await act(async () => toast.action!.onClick());
  expect(desktopApi.openFolder).toHaveBeenCalledTimes(1);
});
