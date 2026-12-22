import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { Dialog } from "../../ui/components";
import { FileRecoveryPanel } from "./FileRecoveryPanel";
import type { ProjectSidebarDocumentItem } from "../layout/ProjectSidebar";
const mocks = vi.hoisted(() => ({ binding: vi.fn(), resolve: vi.fn(), recover: vi.fn() }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: mocks.binding } }));
vi.mock("../../services/projectFileApi", () => ({ projectFileApi: { resolve: mocks.resolve, recoverMissing: mocks.recover } }));
vi.mock("../document/ProjectFileIdentityActions", () => ({ ProjectFileIdentityActions: ({alternatives}: {alternatives: React.ReactNode}) => <div>{alternatives}</div> }));
vi.mock("../document/FileVersions", () => ({ default: ({ onClose }: { onClose: () => void }) => <Dialog open title="文件历史" onClose={onClose}><button onClick={onClose}>关闭历史</button></Dialog> }));
vi.mock("./FileRecoveryWorking", async () => {
  const { useEffect } = await import("react");
  return { FileRecoveryWorking: ({ onRecovered, onPendingChange }: { onRecovered: (next: unknown) => void; onPendingChange: (value: boolean) => void }) => {
    useEffect(() => onPendingChange(false), [onPendingChange]);
    return <button onClick={() => onRecovered({ ...file, versionNumber: 4, contentHash: "archived-copy" })}>模拟副本已保留</button>;
  } };
});
const item = { id: 4, projectId: 7, name: "lost.txt", mimeType: "text/plain", health: "missing" } as ProjectSidebarDocumentItem;
const binding = { workspaceId: "w", generation: "g" };
const file = { state: "missing", relativePath: "lost.txt", versionNumber: 3, contentHash: "h", reason: null };
beforeEach(() => { vi.resetAllMocks(); mocks.binding.mockResolvedValue(binding); mocks.resolve.mockResolvedValue(file); mocks.recover.mockResolvedValue({ ...file, state: "ready" }); });
function open() { fireEvent.click(screen.getByRole("button", { name: /个文件需要处理/ })); }
it("removes the entry and dialog after all files are resolved", async () => {
  const changed = vi.fn(); const view = render(<FileRecoveryPanel documents={[item]} workspaceRoot="/w" projectId={7} onChanged={changed} />); open();
  fireEvent.click(await screen.findByRole("button", { name: "恢复到原位置" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(mocks.recover).toHaveBeenCalledWith(binding, expect.objectContaining({ id: "4" }), 3, "h");
  view.rerender(<FileRecoveryPanel documents={[]} workspaceRoot="/w" projectId={7} onChanged={changed} />);
  expect(screen.queryByRole("region", { name: "lost.txt恢复操作" })).toBeNull(); expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.queryByRole("button", {name:/个文件需要处理/})).toBeNull();
});
it("closes during an unresolved request, reopens and retries a failure", async () => {
  let finish!: (value: unknown) => void; mocks.resolve.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockRejectedValueOnce(new Error("offline"));
  const changed = vi.fn(); render(<FileRecoveryPanel documents={[item]} workspaceRoot="/w" projectId={7} onChanged={changed} />); open();
  await waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(1)); fireEvent.click(screen.getByRole("button", { name: "关闭对话框" }));
  await act(async () => finish({ ...file, state: "ready" })); expect(changed).not.toHaveBeenCalled();
  open(); expect(await screen.findByRole("alert")).toHaveTextContent("请检查文件夹是否可用");
  fireEvent.click(screen.getByRole("button", { name: "重新检查" })); expect(await screen.findByRole("button", { name: "恢复到原位置" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "查看历史版本" })); fireEvent.click(screen.getByRole("button", { name: "关闭历史" }));
});
it("can close a failed restore and retry after reopening", async () => {
  mocks.recover.mockRejectedValueOnce(new Error("path occupied")); render(<FileRecoveryPanel documents={[item]} workspaceRoot="/w" projectId={7} onChanged={() => {}} />); open();
  fireEvent.click(await screen.findByRole("button", { name: "恢复到原位置" })); expect(await screen.findByRole("alert")).toHaveTextContent("请检查原位置是否已被占用");
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" })); expect(screen.queryByRole("alert")).toBeNull();
  open(); expect(await screen.findByRole("button", { name: "恢复到原位置" })).toBeVisible();
});
it("opens recovery in a bounded dialog and shows paths for duplicate names", async () => {
  render(<FileRecoveryPanel documents={[{ ...item, managedPath: "/project/a/lost.txt" }, { ...item, id: 5, managedPath: "/project/b/lost.txt" }]} rootPath="/project" workspaceRoot="/w" projectId={7} onChanged={() => {}} />);
  expect(screen.queryByRole("dialog")).toBeNull(); fireEvent.click(screen.getByRole("button", { name: /个文件需要处理/ }));
  expect(screen.getByRole("dialog", { name: "找回文件" })).toBeVisible();
  expect(screen.getByText("a/lost.txt")).toBeVisible(); expect(screen.getByText("b/lost.txt")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" })); expect(screen.queryByRole("dialog")).toBeNull();
});
it("keeps nested history modal above recovery and Escape closes only the top layer", async () => {
  render(<FileRecoveryPanel documents={[item]} workspaceRoot="/w" projectId={7} onChanged={() => {}} />); open();
  fireEvent.click(await screen.findByRole("button", { name: "查看历史版本" }));
  expect(screen.getByRole("dialog", { name: "文件历史" })).toBeVisible();
  expect(screen.getByRole("dialog", { name: "找回文件" }).closest("[data-dialog-portal]")).toHaveAttribute("inert");
  fireEvent.keyDown(document, { key: "Escape" }); expect(screen.getByRole("dialog", { name: "找回文件" })).toBeVisible();
  fireEvent.keyDown(document, { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull();
});
it("cuts off old operations when navigation observes a new workspace generation", async () => {
  let finish!: (value: unknown) => void; mocks.resolve.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })); const changed = vi.fn();
  const view = render(<FileRecoveryPanel navigationBinding={binding} documents={[item]} workspaceRoot="/w" projectId={7} onChanged={changed} />); open();
  await waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(1));
  mocks.binding.mockResolvedValue({ ...binding, generation: "next" });
  view.rerender(<FileRecoveryPanel navigationBinding={{ ...binding, generation: "next" }} documents={[item]} workspaceRoot="/w" projectId={7} onChanged={changed} />);
  await act(async () => finish({ ...file, state: "ready" })); expect(changed).not.toHaveBeenCalled();
  expect(await screen.findByRole("button", { name: "恢复到原位置" })).toBeVisible();
});
it("rechecks the registered baseline after saving a working copy before missing-file recovery", async () => {
  mocks.resolve.mockResolvedValueOnce(file);
  render(<FileRecoveryPanel documents={[item]} workspaceRoot="/w" projectId={7} onChanged={() => {}} />); open();
  fireEvent.click(await screen.findByRole("button", { name: "模拟副本已保留" }));
  expect(mocks.resolve).toHaveBeenCalledTimes(1);
  fireEvent.click(await screen.findByRole("button", { name: "恢复到原位置" }));
  await waitFor(() => expect(mocks.recover).toHaveBeenCalledWith(binding, expect.objectContaining({ id: "4" }), 4, "archived-copy"));
});

it("rejects a new workspace generation before resolving a stale recovery row", async () => {
  mocks.binding.mockResolvedValue({ ...binding, generation: "other" });
  render(<FileRecoveryPanel documents={[item]} workspaceRoot="/w" projectId={7} navigationBinding={binding} onChanged={() => {}} />);
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent("工作区已切换");
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "恢复到原位置" })).toBeNull();
});

it("never renders controls or loads anything for a healthy list", () => {
  const {container}=render(<FileRecoveryPanel documents={[]} workspaceRoot="/w" projectId={7} onChanged={vi.fn()} />);
  expect(container).toBeEmptyDOMElement();
  expect(mocks.binding).not.toHaveBeenCalled();
  expect(mocks.resolve).not.toHaveBeenCalled();
});
it("goes straight to the only file and stops waiting without accepting an old response", async () => {
  let finish!: (value: unknown) => void;
  mocks.resolve.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const changed = vi.fn();
  render(<FileRecoveryPanel documents={[item]} workspaceRoot="/w" projectId={7} onChanged={changed} />);
  open();
  await waitFor(() => expect(mocks.resolve).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button",{name:"停止等待"}));
  fireEvent.click(screen.getByRole("button",{name:"重新检查"}));
  expect(await screen.findByRole("button",{name:"恢复到原位置"})).toBeVisible();
  await act(async () => finish({...file,state:"ready"}));
  expect(changed).not.toHaveBeenCalled();
});
