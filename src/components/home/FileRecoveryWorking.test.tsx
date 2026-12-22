import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { FileRecoveryWorking } from "./FileRecoveryWorking";
const mocks = vi.hoisted(() => ({ read: vi.fn(), archive: vi.fn(), resolve: vi.fn() }));
vi.mock("../../services/fileWorkingApi", () => ({ fileWorkingApi: { recoveryRead: mocks.read, recoveryArchive: mocks.archive } }));
vi.mock("../../services/projectFileApi", () => ({ projectFileApi: { resolve: mocks.resolve } }));
const binding = { workspaceId: "w", generation: "g" };
const object = { workspaceId: "w", kind: "file" as const, id: "1", scope: { kind: "workspace" as const } };
const copy = { object, revision: 4, contentHash: "h", archivedVersionNumber: 2, name: "draft.txt", base64: "eA==", pendingArchive: true };
beforeEach(() => { vi.resetAllMocks(); mocks.read.mockResolvedValue(copy); mocks.archive.mockResolvedValue({}); mocks.resolve.mockResolvedValue({ state: "ready" }); });
it("requires explicit confirmation and archives the displayed baseline before resolve", async () => {
  const recovered = vi.fn(); render(<FileRecoveryWorking binding={binding} object={object} onRecovered={recovered} />);
  const button = await screen.findByRole("button", { name: "保留副本并重新核对" }); expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(button);
  await waitFor(() => expect(recovered).toHaveBeenCalledTimes(1));
  expect(mocks.archive).toHaveBeenCalledWith(binding, { object, expectedRevision: 4, expectedContentHash: "h", expectedVersionNumber: 2 });
  expect(mocks.resolve).toHaveBeenCalledWith(binding, object);
});
it("allows retry after a failed read and does not block other operations without a copy", async () => {
  mocks.read.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ...copy, pendingArchive: false });
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline"); fireEvent.click(screen.getByRole("button", { name: "重新读取副本" }));
  expect(await screen.findByText(/没有待归档副本/)).toBeVisible(); expect(screen.queryByRole("checkbox")).toBeNull();
});
it("isolates a late archive completion after closing and reopening", async () => {
  let complete!: () => void; mocks.archive.mockReturnValue(new Promise<void>(resolve => { complete = resolve; }));
  const recovered = vi.fn(); const view = render(<FileRecoveryWorking binding={binding} object={object} onRecovered={recovered} />);
  await screen.findByRole("checkbox"); fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: "保留副本并重新核对" }));
  view.unmount(); render(<FileRecoveryWorking binding={binding} object={object} onRecovered={recovered} />);
  await act(async () => complete()); expect(mocks.resolve).not.toHaveBeenCalled(); expect(recovered).not.toHaveBeenCalled();
});
it("drops responses from a previous workspace binding", async () => {
  let complete!: (value: typeof copy) => void; mocks.read.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const view = render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  view.rerender(<FileRecoveryWorking binding={{ ...binding, generation: "next" }} object={object} onRecovered={() => {}} />);
  await screen.findByRole("checkbox"); await act(async () => complete({ ...copy, name: "stale.txt" })); expect(screen.queryByText(/stale.txt/)).toBeNull();
});
it("treats NOT_FOUND as no saved copy", async () => {
  mocks.read.mockRejectedValue({ code: "NOT_FOUND", message: "missing working state" });
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={() => {}} />);
  expect(await screen.findByText(/没有待归档副本/)).toBeVisible(); expect(screen.queryByRole("alert")).toBeNull();
});
it("clears archive confirmation after preservation even if external resolve fails", async () => {
  mocks.resolve.mockRejectedValue(new Error("external unavailable")); const recovered = vi.fn();
  render(<FileRecoveryWorking binding={binding} object={object} onRecovered={recovered} />);
  fireEvent.click(await screen.findByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: "保留副本并重新核对" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("external unavailable"); expect(screen.getByText(/副本已保留在历史/)).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull(); expect(recovered).toHaveBeenCalledTimes(1);
});
