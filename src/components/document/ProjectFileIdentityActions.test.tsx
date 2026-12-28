import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import type { ProjectDirectoryFile } from "../../lib/file-types";
import { notifyProjectFilesChanged } from "../../lib/project-file-navigation";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { projectFileApi } from "../../services/projectFileApi";
import { desktopApi } from "../../services/desktopApi";
import { projectDirectoryApi } from "../../services/projectDirectoryApi";
import { ProjectFileIdentityActions } from "./ProjectFileIdentityActions";
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: vi.fn() } }));
vi.mock("../../services/projectFileApi", () => ({
  projectFileApi: {
    resolve: vi.fn(),
    move: vi.fn(),
    rename: vi.fn(),
    reconcile: vi.fn(),
    checkLocation: vi.fn(),
    locationCandidates: vi.fn(),
    openLocal: vi.fn(),
  },
}));
vi.mock("../../services/desktopApi", () => ({ desktopApi: { pickFile: vi.fn() } }));
vi.mock("../../services/projectDirectoryApi", () => ({ projectDirectoryApi: { resolveReference: vi.fn() } }));
vi.mock("../../lib/project-file-navigation", () => ({ notifyProjectFilesChanged: vi.fn() }));
const binding = { workspaceId: "w", generation: "g" };
const object = { workspaceId: "w", scope: { kind: "project" as const, projectId: 2 }, kind: "file" as const, id: "7" };
const file: ProjectDirectoryFile = {
  object,
  relativePath: "old.txt",
  name: "old.txt",
  versionNumber: 3,
  contentHash: "hash3",
  state: "ready",
  reason: null,
};
const props = { workspaceRoot: "/workspace", projectId: 2, fileId: 7, visible: true };
const checked = { relativePath: "found.txt", sameContent: true, stamp: "checked-stamp", bytes: 12, modifiedAtMs: null };
const candidate = {
  relativePath: "found.txt",
  bytes: 12,
  modifiedAtMs: null,
  sameIdentity: true,
  sameName: false,
  stamp: "listed-stamp",
};
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
function view() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    onChanged = vi.fn(),
    invalidate = vi.spyOn(client, "invalidateQueries");
  const wrap = (next = props) => (
    <QueryClientProvider client={client}>
      <ProjectFileIdentityActions {...next} onChanged={onChanged} />
    </QueryClientProvider>
  );
  return { ...render(wrap()), wrap, onChanged, invalidate };
}
async function open() {
  fireEvent.click(screen.getByRole("button", { name: "文件位置" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "重新检查" })).toBeEnabled());
}
async function missing() {
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...file, state: "missing" });
  const v = view();
  await open();
  return v;
}
async function select() {
  fireEvent.click(screen.getByRole("button", { name: "选择文件" }));
  await screen.findByRole("button", { name: "使用这个文件" });
}
async function search() {
  fireEvent.click(screen.getByRole("button", { name: "在项目中查找" }));
  await screen.findByRole("button", { name: "选择 found.txt" });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(recordDocumentApi.bindingGet).mockResolvedValue(binding);
  vi.mocked(projectFileApi.resolve).mockResolvedValue(file);
  vi.mocked(projectFileApi.move).mockResolvedValue({ ...file, relativePath: "new.txt" });
  vi.mocked(projectFileApi.rename).mockResolvedValue({ ...file, relativePath: "new.txt" });
  vi.mocked(projectFileApi.reconcile).mockResolvedValue({ ...file, relativePath: "found.txt" });
  vi.mocked(projectFileApi.checkLocation).mockResolvedValue(checked);
  vi.mocked(desktopApi.pickFile).mockResolvedValue("/project/found.txt");
  vi.mocked(projectDirectoryApi.resolveReference).mockResolvedValue("found.txt");
  vi.mocked(projectFileApi.locationCandidates).mockResolvedValue({
    candidates: [candidate],
    nextCursor: null,
    skipped: 0,
    claimed: 0,
  });
});
it("loads lazily and opens the bound current file", async () => {
  view();
  expect(projectFileApi.resolve).not.toHaveBeenCalled();
  await open();
  fireEvent.click(screen.getByRole("button", { name: "在本地打开当前文件" }));
  await waitFor(() => expect(projectFileApi.openLocal).toHaveBeenCalledWith(binding, object));
});
it("keeps local open errors actionable", async () => {
  vi.mocked(projectFileApi.openLocal).mockRejectedValue(new Error("文件占用"));
  view();
  await open();
  fireEvent.click(screen.getByRole("button", { name: "在本地打开当前文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("文件占用");
  fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
  expect(screen.queryByRole("alert")).toBeNull();
});
it.each(["move", "rename"] as const)("retains ID CAS and refreshes after %s", async (action) => {
  const v = view();
  await open();
  v.onChanged.mockClear();
  v.invalidate.mockClear();
  fireEvent.change(screen.getByLabelText(action === "move" ? "同项目目标相对路径" : "新文件名"), {
    target: { value: "new.txt" },
  });
  fireEvent.click(screen.getByRole("button", { name: action === "move" ? "移动文件" : "重命名文件" }));
  await waitFor(() => expect(v.onChanged).toHaveBeenCalledOnce());
  expect(projectFileApi[action]).toHaveBeenCalledWith(binding, object, "new.txt", 3, "hash3");
  expect(v.invalidate).toHaveBeenCalledWith({ queryKey: ["documentVersions", 7] });
  expect(v.invalidate).toHaveBeenCalledWith({ queryKey: ["project-page", 2] });
});
it("offers two understandable actions without declarations or path entry", async () => {
  await missing();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByRole("button", { name: "选择文件" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "在项目中查找" })).toBeEnabled();
});
it("checks a picked file before asking to use it and binds the checked stamp", async () => {
  const v = await missing();
  await select();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
  expect(desktopApi.pickFile).toHaveBeenCalledWith({ title: "选择要找回的文件" });
  expect(projectDirectoryApi.resolveReference).toHaveBeenCalledWith(2, "/project/found.txt");
  expect(projectFileApi.checkLocation).toHaveBeenCalledWith(binding, object, "found.txt", 3, "hash3", undefined);
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  await waitFor(() => expect(v.onChanged).toHaveBeenCalledOnce());
  expect(projectFileApi.reconcile).toHaveBeenCalledWith(
    binding,
    object,
    "found.txt",
    3,
    "hash3",
    "location",
    "checked-stamp",
  );
});
it("shows only save as new version when the system finds changed content", async () => {
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...file, state: "ambiguous" });
  vi.mocked(projectFileApi.checkLocation).mockResolvedValue({ ...checked, relativePath: "old.txt", sameContent: false });
  view();
  await open();
  expect(await screen.findByRole("button", { name: "保存为新版本" })).toBeEnabled();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "使用这个文件" })).toBeNull();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存为新版本" }));
  await waitFor(() =>
    expect(projectFileApi.reconcile).toHaveBeenCalledWith(
      binding,
      object,
      "old.txt",
      3,
      "hash3",
      "replacement",
      "checked-stamp",
    ),
  );
});
it("does nothing when the system picker is cancelled", async () => {
  vi.mocked(desktopApi.pickFile).mockResolvedValue(null);
  await missing();
  fireEvent.click(screen.getByRole("button", { name: "选择文件" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "选择文件" })).toBeEnabled());
  expect(projectDirectoryApi.resolveReference).not.toHaveBeenCalled();
  expect(projectFileApi.checkLocation).not.toHaveBeenCalled();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
});
it("requires a fresh choice after reselecting and never reuses old approval", async () => {
  await missing();
  await select();
  fireEvent.click(screen.getByRole("button", { name: "重新选择" }));
  expect(screen.queryByRole("button", { name: "使用这个文件" })).toBeNull();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
  vi.mocked(projectFileApi.checkLocation).mockResolvedValue({ ...checked, sameContent: false, stamp: "new" });
  fireEvent.click(screen.getByRole("button", { name: "选择文件" }));
  await screen.findByRole("button", { name: "保存为新版本" });
  fireEvent.click(screen.getByRole("button", { name: "保存为新版本" }));
  await waitFor(() =>
    expect(projectFileApi.reconcile).toHaveBeenCalledWith(binding, object, "found.txt", 3, "hash3", "replacement", "new"),
  );
});
it("does not submit an inaccessible or out of scope selection", async () => {
  vi.mocked(projectDirectoryApi.resolveReference).mockRejectedValue(new Error("请选择项目内的文件"));
  await missing();
  fireEvent.click(screen.getByRole("button", { name: "选择文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("请选择项目内");
  expect(projectFileApi.checkLocation).not.toHaveBeenCalled();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
});
it("keeps CAS errors visible and retries with the checked stamp", async () => {
  vi.mocked(projectFileApi.reconcile).mockRejectedValue(new Error("文件已变化"));
  const v = await missing();
  await select();
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("文件已变化");
  expect(v.onChanged).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  await waitFor(() => expect(projectFileApi.reconcile).toHaveBeenCalledTimes(2));
  expect(projectFileApi.reconcile).toHaveBeenLastCalledWith(
    binding,
    object,
    "found.txt",
    3,
    "hash3",
    "location",
    "checked-stamp",
  );
});
it("blocks duplicate submission and ignores hidden tab completion", async () => {
  const pending = deferred<ProjectDirectoryFile>();
  vi.mocked(projectFileApi.reconcile).mockReturnValue(pending.promise);
  const v = await missing();
  await select();
  const button = screen.getByRole("button", { name: "使用这个文件" });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(projectFileApi.reconcile).toHaveBeenCalledOnce());
  v.rerender(v.wrap({ ...props, visible: false }));
  await act(async () => pending.resolve(file));
  expect(v.onChanged).not.toHaveBeenCalled();
});
it.each(["before", "after"] as const)("rejects workspace generation changes %s a commit", async (when) => {
  const v = await missing();
  await select();
  if (when === "before") vi.mocked(recordDocumentApi.bindingGet).mockResolvedValue({ ...binding, generation: "next" });
  else
    vi.mocked(projectFileApi.reconcile).mockImplementation(async () => {
      vi.mocked(recordDocumentApi.bindingGet).mockResolvedValue({ ...binding, generation: "next" });
      return file;
    });
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("工作区已切换");
  if (when === "before") expect(projectFileApi.reconcile).not.toHaveBeenCalled();
  expect(v.onChanged).not.toHaveBeenCalled();
});
it("rejects forged resolved ownership", async () => {
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...file, object: { ...object, id: "99" } });
  view();
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("文件已不在原项目");
  expect(projectFileApi.openLocal).not.toHaveBeenCalled();
});
it("allows legacy registration only after the actual action", async () => {
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...file, state: "ambiguous", contentHash: null });
  const v = view();
  await open();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "使用当前文件" }));
  await waitFor(() => expect(v.onChanged).toHaveBeenCalledOnce());
  expect(projectFileApi.reconcile).toHaveBeenCalledWith(binding, object, "old.txt", 3, null, "registration");
});
it("keeps failed legacy registration actionable", async () => {
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...file, state: "ambiguous", contentHash: null });
  vi.mocked(projectFileApi.reconcile).mockRejectedValue(new Error("无法读取"));
  const v = view();
  await open();
  fireEvent.click(screen.getByRole("button", { name: "使用当前文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("无法读取");
  expect(v.onChanged).not.toHaveBeenCalled();
});
it("reports unavailable snapshots without a successful recovery", async () => {
  vi.mocked(projectFileApi.reconcile).mockResolvedValue({ ...file, state: "unavailable", reason: "文件过大" });
  const v = await missing();
  await select();
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("文件过大");
  expect(screen.queryByRole("button", { name: "在本地打开当前文件" })).toBeNull();
});
it("discards a late initial resolve after changing File", async () => {
  const pending = deferred<ProjectDirectoryFile>();
  vi.mocked(projectFileApi.resolve)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ ...file, object: { ...object, id: "8" }, relativePath: "other.txt" });
  const v = view();
  fireEvent.click(screen.getByRole("button", { name: "文件位置" }));
  v.rerender(v.wrap({ ...props, fileId: 8 }));
  await act(async () => pending.resolve(file));
  expect(screen.queryByText("old.txt")).toBeNull();
  expect(v.onChanged).not.toHaveBeenCalled();
});
it("cancels binding acquisition on close", async () => {
  const pending = deferred<typeof binding>();
  vi.mocked(recordDocumentApi.bindingGet).mockReturnValueOnce(pending.promise);
  view();
  fireEvent.click(screen.getByRole("button", { name: "文件位置" }));
  fireEvent.click(screen.getByRole("button", { name: "文件位置" }));
  await act(async () => pending.resolve(binding));
  expect(projectFileApi.resolve).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "找回文件" })).toBeNull();
});
it("checks candidates with listed stamp and submits only the newly checked stamp", async () => {
  await missing();
  expect(projectFileApi.locationCandidates).not.toHaveBeenCalled();
  await search();
  fireEvent.click(screen.getByRole("button", { name: "选择 found.txt" }));
  await screen.findByRole("button", { name: "使用这个文件" });
  expect(projectFileApi.checkLocation).toHaveBeenCalledWith(binding, object, "found.txt", 3, "hash3", "listed-stamp");
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  await waitFor(() =>
    expect(projectFileApi.reconcile).toHaveBeenCalledWith(
      binding,
      object,
      "found.txt",
      3,
      "hash3",
      "location",
      "checked-stamp",
    ),
  );
});
it("accumulates pages and retries a failed page without guessing a result", async () => {
  vi.mocked(projectFileApi.locationCandidates)
    .mockResolvedValueOnce({ candidates: [candidate], nextCursor: "next", skipped: 1, claimed: 2 })
    .mockRejectedValueOnce(new Error("暂时无法读取"))
    .mockResolvedValueOnce({ candidates: [], nextCursor: null, skipped: 0, claimed: 0 });
  await missing();
  await search();
  fireEvent.click(screen.getByRole("button", { name: "继续查找" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法读取");
  fireEvent.click(screen.getByRole("button", { name: "重试查找" }));
  await waitFor(() => expect(projectFileApi.locationCandidates).toHaveBeenCalledTimes(3));
  expect(projectFileApi.locationCandidates).toHaveBeenLastCalledWith(binding, object, 3, "hash3", "next");
  expect(screen.getByRole("button", { name: "选择 found.txt" })).toBeEnabled();
});
it("ignores a late check after cancellation", async () => {
  const pending = deferred<typeof checked>();
  vi.mocked(projectFileApi.checkLocation).mockReturnValue(pending.promise);
  await missing();
  fireEvent.click(screen.getByRole("button", { name: "选择文件" }));
  await waitFor(() => expect(projectFileApi.checkLocation).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "取消等待" }));
  await act(async () => pending.resolve(checked));
  expect(screen.queryByRole("button", { name: "使用这个文件" })).toBeNull();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
});
it("releases each cursor once and releases late pages after closing", async () => {
  const pending = deferred<{ candidates: (typeof candidate)[]; nextCursor: string; skipped: number; claimed: number }>();
  vi.mocked(projectFileApi.locationCandidates).mockImplementation(async (_b, _o, _v, _h, cursor, discard) => {
    if (discard) return { candidates: [], nextCursor: null, skipped: 0, claimed: 0 };
    if (cursor === "page2") return pending.promise;
    return { candidates: [candidate], nextCursor: "page2", skipped: 0, claimed: 0 };
  });
  await missing();
  await search();
  fireEvent.click(screen.getByRole("button", { name: "继续查找" }));
  await waitFor(() => expect(projectFileApi.locationCandidates).toHaveBeenCalledWith(binding, object, 3, "hash3", "page2"));
  fireEvent.click(screen.getByRole("button", { name: "关闭查找" }));
  await act(async () => pending.resolve({ candidates: [], nextCursor: "late", skipped: 0, claimed: 0 }));
  for (const cursor of ["page2", "late"])
    expect(
      vi.mocked(projectFileApi.locationCandidates).mock.calls.filter((c) => c[4] === cursor && c[5] === true),
    ).toHaveLength(1);
  expect(screen.queryByRole("region", { name: "找到的文件" })).toBeNull();
});
it("releases retained cursors on restart and File switch", async () => {
  let count = 0;
  vi.mocked(projectFileApi.locationCandidates).mockImplementation(async (_b, _o, _v, _h, _c, discard) =>
    discard
      ? { candidates: [], nextCursor: null, skipped: 0, claimed: 0 }
      : { candidates: [candidate], nextCursor: `cursor${++count}`, skipped: 0, claimed: 0 },
  );
  const v = await missing();
  await search();
  fireEvent.click(screen.getByRole("button", { name: "重新查找" }));
  await waitFor(() =>
    expect(projectFileApi.locationCandidates).toHaveBeenCalledWith(binding, object, 3, "hash3", "cursor1", true),
  );
  await waitFor(() => expect(count).toBe(2));
  v.rerender(v.wrap({ ...props, fileId: 8 }));
  expect(projectFileApi.locationCandidates).toHaveBeenCalledWith(binding, object, 3, "hash3", "cursor2", true);
});
it("rejects a failed or mismatched location check without offering a submit", async () => {
  vi.mocked(projectFileApi.checkLocation).mockResolvedValue({ ...checked, relativePath: "unexpected.txt" });
  await missing();
  fireEvent.click(screen.getByRole("button", { name: "选择文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("文件位置已改变");
  expect(screen.queryByRole("button", { name: "使用这个文件" })).toBeNull();
  expect(projectFileApi.reconcile).not.toHaveBeenCalled();
});
it("moves workspace files with workspace ownership and refresh", async () => {
  const workspaceObject = { ...object, scope: { kind: "workspace" as const } };
  vi.mocked(projectFileApi.resolve).mockResolvedValue({ ...file, object: workspaceObject });
  vi.mocked(projectFileApi.move).mockResolvedValue({ ...file, object: workspaceObject, relativePath: "new.txt" });
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <QueryClientProvider client={client}>
      <ProjectFileIdentityActions {...props} projectId={null} />
    </QueryClientProvider>,
  );
  await open();
  fireEvent.change(screen.getByLabelText("同工作区目标相对路径"), { target: { value: "new.txt" } });
  fireEvent.click(screen.getByRole("button", { name: "移动文件" }));
  await waitFor(() => expect(projectFileApi.move).toHaveBeenCalledWith(binding, workspaceObject, "new.txt", 3, "hash3"));
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["workspace-page"] }));
  expect(notifyProjectFilesChanged).toHaveBeenCalledWith(null, "/workspace");
});

it("retires a changed selection and requires a fresh comparison before retrying", async () => {
  vi.mocked(projectFileApi.reconcile).mockRejectedValueOnce({ code: "source_changed" });
  await missing();
  await select();
  fireEvent.click(screen.getByRole("button", { name: "使用这个文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("重新选择");
  expect(screen.queryByRole("button", { name: "使用这个文件" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
  await select();
  expect(projectFileApi.checkLocation).toHaveBeenCalledTimes(2);
});

it("rejects a recovery image before resolving or comparing it", async () => {
  vi.mocked(desktopApi.pickFile).mockResolvedValue("C:\\project\\image.png");
  await missing();
  fireEvent.click(screen.getByRole("button", { name: "选择文件" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("仅支持 Word");
  expect(projectDirectoryApi.resolveReference).not.toHaveBeenCalled();
  expect(projectFileApi.checkLocation).not.toHaveBeenCalled();
});
it("does not offer unsupported files from a stale recovery candidate page", async () => {
  vi.mocked(projectFileApi.locationCandidates).mockResolvedValue({ candidates: [candidate, {...candidate,relativePath:"saved.asd"}], nextCursor:null, skipped:0, claimed:0 });
  await missing(); await search();
  expect(screen.queryByRole("button", { name: "选择 saved.asd" })).toBeNull();
});
