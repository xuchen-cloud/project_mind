import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { FileRecoveryWorking } from "./FileRecoveryWorking";
const mocks = vi.hoisted(() => ({ compare: vi.fn(), read: vi.fn(), archive: vi.fn(), resolve: vi.fn() }));
vi.mock("../../services/fileWorkingApi", () => ({ fileWorkingApi: { recoveryCompare: mocks.compare, recoveryRead: mocks.read, recoveryArchive: mocks.archive } }));
vi.mock("../../services/projectFileApi", () => ({ projectFileApi: { resolve: mocks.resolve } }));
const binding = { workspaceId: "w", generation: "g" };
const object = { workspaceId: "w", kind: "file" as const, id: "1", scope: { kind: "workspace" as const } };
const copy = { object, revision: 4, contentHash: "h", archivedVersionNumber: 2, name: "draft.txt", base64: "eA==", pendingArchive: true };
beforeEach(() => { vi.resetAllMocks(); mocks.read.mockResolvedValue(copy); mocks.archive.mockResolvedValue({}); mocks.resolve.mockResolvedValue({ state: "ready" }); });
it("preserves the displayed baseline before checking the file again", async () => {
  const recovered = vi.fn(); render(<FileRecoveryWorking binding={binding} object={object} onRecovered={recovered} />);
  const button = await screen.findByRole("button", { name: "保留两份" }); expect(button).toBeEnabled();
  fireEvent.click(button);
  await waitFor(() => expect(recovered).toHaveBeenCalledTimes(1));
  expect(mocks.archive).toHaveBeenCalledWith(binding, { object, expectedRevision: 4, expectedContentHash: "h", expectedVersionNumber: 2 });
  expect(mocks.resolve).toHaveBeenCalledWith(binding, object);
});
it("allows retry after a failed read and does not block other operations without a copy", async () => {
  mocks.read.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ...copy, pendingArchive: false });
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法读取已保存的内容"); fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  expect(await screen.findByText(/没有需要找回的内容/)).toBeVisible(); expect(screen.queryByRole("checkbox")).toBeNull();
});
it("isolates a late archive completion after closing and reopening", async () => {
  let complete!: () => void; mocks.archive.mockReturnValue(new Promise<void>(resolve => { complete = resolve; }));
  const recovered = vi.fn(); const view = render(<FileRecoveryWorking binding={binding} object={object} onRecovered={recovered} />);
  fireEvent.click(await screen.findByRole("button", { name: "保留两份" }));
  view.unmount(); render(<FileRecoveryWorking binding={binding} object={object} onRecovered={recovered} />);
  await act(async () => complete()); expect(mocks.resolve).not.toHaveBeenCalled(); expect(recovered).not.toHaveBeenCalled();
});
it("drops responses from a previous workspace binding", async () => {
  let complete!: (value: typeof copy) => void; mocks.read.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const view = render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  view.rerender(<FileRecoveryWorking binding={{ ...binding, generation: "next" }} object={object} onRecovered={() => {}} />);
  await act(async () => complete({ ...copy, name: "stale.txt" })); expect(screen.queryByText(/stale.txt/)).toBeNull();
});
it("treats NOT_FOUND as no saved copy", async () => {
  mocks.read.mockRejectedValue({ code: "NOT_FOUND", message: "missing working state" });
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  expect(await screen.findByText(/没有需要找回的内容/)).toBeVisible(); expect(screen.queryByRole("alert")).toBeNull();
});
it("keeps preservation success when reading the external file fails", async () => {
  mocks.resolve.mockRejectedValue(new Error("external unavailable")); const recovered = vi.fn();
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={recovered} />);
  fireEvent.click(await screen.findByRole("button", { name: "保留两份" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法读取原文件"); expect(screen.getByText(/两份内容都已保留/)).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull(); expect(recovered).toHaveBeenCalledTimes(1);
});

it("shows both texts, timestamp and explicit preservation consequence", async () => {
  mocks.compare.mockResolvedValue({ ...copy, savedPreview: { state: "text", text: "saved text", modifiedAtMs: 1000 }, externalPreview: { state: "text", text: "external text", modifiedAtMs: 2000 } });
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "比较内容" }));
  expect(await screen.findByText("saved text")).toBeVisible(); expect(screen.getByText("external text")).toBeVisible();
  expect(screen.getByText(/保留两份后/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "收起比较" }));
  expect(screen.queryByText("external text")).toBeNull(); expect(mocks.archive).not.toHaveBeenCalled();
});
it("isolates comparison completion after unmount", async () => {
  let complete!: (value: typeof copy) => void;
  mocks.compare.mockReturnValue(new Promise(resolve => { complete = resolve; }));
  const view = render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "比较内容" }));
  view.unmount();
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  await act(async () => complete({ ...copy, name: "stale comparison" }));
  expect(screen.queryByRole("button", { name: "收起比较" })).toBeNull();
});
it("stops waiting, retries, and ignores the earlier comparison", async () => {
  let complete!: (value: typeof copy) => void;
  mocks.compare.mockReturnValue(new Promise(resolve => { complete = resolve; }));
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "比较内容" }));
  fireEvent.click(screen.getByRole("button", { name: "停止等待" }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  expect(await screen.findByRole("button", { name: "保留两份" })).toBeEnabled();
  await act(async () => complete({ ...copy, name: "late.txt" }));
  expect(screen.queryByText(/late.txt/)).toBeNull();
});

it("hides inline empty content and reports no pending changes", async () => {
  mocks.read.mockResolvedValue({...copy,pendingArchive:false});
  const pending = vi.fn();
  const view = render(<FileRecoveryWorking inline binding={binding} object={object} onRecovered={() => {}} onPendingChange={pending}/>);
  expect(screen.getByRole("button", { name: "停止等待" })).toBeEnabled();
  await waitFor(() => expect(pending).toHaveBeenCalledWith(false));
  expect(view.container).toBeEmptyDOMElement();
});
it("reports a pending inline conflict without asking for a checkbox", async () => {
  const pending = vi.fn();
  render(<FileRecoveryWorking inline binding={binding} object={object} onRecovered={() => {}} onPendingChange={pending}/>);
  expect(await screen.findByRole("button",{name:"保留两份"})).toBeEnabled();
  expect(pending).toHaveBeenCalledWith(true);
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("keeps retry available when an inline read error is dismissed", async () => {
  mocks.read.mockRejectedValueOnce(new Error("read failed"));
  render(<FileRecoveryWorking inline binding={binding} object={object} onRecovered={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "关闭提示" }));
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  expect(await screen.findByRole("button", { name: "保留两份" })).toBeEnabled();
});
it("does not promise a second copy when the original is missing", async () => {
  render(<FileRecoveryWorking inline missing binding={binding} object={object} onRecovered={vi.fn()} />);
  expect(await screen.findByRole("button", { name: "保存到历史版本" })).toBeEnabled();
  expect(screen.queryByText(/两份/)).toBeNull();
});
