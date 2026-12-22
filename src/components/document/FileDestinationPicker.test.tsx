import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { FileDestinationPicker } from "./FileDestinationPicker";
const api = vi.hoisted(() => ({ list: vi.fn(), binding: vi.fn() }));
vi.mock("../../services/projectDirectoryApi", () => ({ projectDirectoryApi: { list: api.list } }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: api.binding } }));
const binding = { workspaceId: "w", generation: "g" };
const dir = (name: string, parent = "") => ({ name, relativePath: parent ? `${parent}/${name}` : name, kind: "directory", bytes: 0 });
beforeEach(() => { vi.resetAllMocks(); api.binding.mockResolvedValue(binding); api.list.mockResolvedValue([]); });
function setup(extra = {}) { const choose = vi.fn(), cancel = vi.fn(); const props = { workspaceRoot: "/w", projectId: 7, binding, rootLabel: "项目资料", initialParent: "", onChoose: choose, onCancel: cancel, ...extra }; return { ...render(<FileDestinationPicker {...props} />), choose, cancel, props }; }
it("browses only directories and selects an empty directory with its verified binding", async () => {
  api.list.mockImplementation(async (_owner, path) => path === "" ? [dir("资料"), { ...dir("a.txt"), kind: "file" }] : []);
  const { choose } = setup(); fireEvent.click(await screen.findByRole("button", { name: "打开目录 资料" }));
  expect(await screen.findByText("此目录没有子目录，可以选择当前目录。")).toBeVisible(); expect(screen.queryByText("a.txt")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "选择当前目录" })); await waitFor(() => expect(choose).toHaveBeenCalledWith("资料", binding));
});
it("supports pagination, parent navigation and root navigation", async () => {
  api.list.mockImplementation(async (_owner, path) => path === "" ? Array.from({ length: 60 }, (_, index) => dir(`dir-${index}`)) : [dir("child", path)]);
  setup(); await screen.findByRole("button", { name: "打开目录 dir-0" }); expect(screen.queryByRole("button", { name: "打开目录 dir-59" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "下一页" })); fireEvent.click(screen.getByRole("button", { name: "打开目录 dir-59" }));
  fireEvent.click(await screen.findByRole("button", { name: "打开目录 child" })); await waitFor(() => expect(api.list).toHaveBeenCalledWith(7, "dir-59/child"));
  fireEvent.click(screen.getByRole("button", { name: "返回上级" })); await waitFor(() => expect(screen.getByText("当前位置：项目资料/dir-59")).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "返回根目录" })); expect(await screen.findByRole("button", { name: "打开目录 dir-0" })).toBeVisible();
});
it("keeps unreadable errors retryable and permits exiting to parent or closing", async () => {
  api.list.mockRejectedValueOnce(new Error("权限不足")); const { cancel } = setup({ initialParent: "private" });
  expect(await screen.findByRole("alert")).toHaveTextContent("权限不足"); expect(screen.getByRole("button", { name: "选择当前目录" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "重试读取目录" })); expect(await screen.findByText(/没有子目录/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "返回上级" })); await waitFor(() => expect(api.list).toHaveBeenCalledWith(7, ""));
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" })); expect(cancel).toHaveBeenCalledOnce();
});
it("rejects a changed generation at selection and suppresses completion after closing", async () => {
  const { choose, cancel } = setup(); await screen.findByText(/没有子目录/);
  api.binding.mockResolvedValue({ ...binding, generation: "changed" }); fireEvent.click(screen.getByRole("button", { name: "选择当前目录" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("工作区已变化"); expect(choose).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: "Escape" }); expect(cancel).toHaveBeenCalledOnce();
});
it("isolates a pending old read when workspace changes", async () => {
  let finish!: (value: unknown[]) => void; api.list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { rerender, props } = setup(); await waitFor(() => expect(api.list).toHaveBeenCalledOnce());
  api.binding.mockResolvedValue({ workspaceId: "next", generation: "g2" }); rerender(<FileDestinationPicker {...props} workspaceRoot="/next" binding={{ workspaceId: "next", generation: "g2" }} />);
  await screen.findByText(/没有子目录/); await act(async () => finish([dir("stale")])); expect(screen.queryByRole("button", { name: "打开目录 stale" })).toBeNull();
});
it("suppresses a pending selection after cancellation and can reopen cleanly", async () => {
  const { choose, cancel, unmount, props } = setup(); await screen.findByText(/没有子目录/);
  let finish!: (value: unknown[]) => void; api.list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "选择当前目录" })); await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "取消" })); await act(async () => finish([])); expect(cancel).toHaveBeenCalledOnce(); expect(choose).not.toHaveBeenCalled();
  unmount(); render(<FileDestinationPicker {...props} />); expect(await screen.findByText(/没有子目录/)).toBeVisible();
});
it("freezes the acquired binding when none is supplied and rejects a generation change during reading", async () => {
  api.binding.mockResolvedValueOnce(binding).mockResolvedValueOnce({ ...binding, generation: "changed" });
  const { choose } = setup({ binding: undefined }); expect(await screen.findByRole("alert")).toHaveTextContent("工作区已变化");
  expect(screen.getByRole("button", { name: "选择当前目录" })).toBeDisabled(); expect(choose).not.toHaveBeenCalled();
});
