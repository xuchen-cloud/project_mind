import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileDropSurface } from "./FileDropSurface";
import { useFeedbackStore } from "../../state/feedback-store";
const listeners = vi.hoisted(() => [] as Array<(event: { payload: unknown }) => Promise<unknown>>);
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onDragDropEvent: vi.fn(async callback => { listeners.push(callback); return () => {}; }) }) }));
const native = vi.hoisted(() => ({ ipc: vi.fn(), agent: vi.fn(), binding: vi.fn(async () => ({ workspaceId: "w", generation: "g" })) }));
vi.mock("../../services/desktopApi", () => ({ desktopApi: { fileCommand: native.ipc, command: native.agent } }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: native.binding } }));
const inspect = vi.hoisted(() => vi.fn());
vi.mock("../../services/fileDropPlanApi", async original => ({
  ...await original<typeof import("../../services/fileDropPlanApi")>(), inspectFileDrop: inspect,
}));
const plainEntry = (sourcePath: string) => ({sourcePath, relativePath:sourcePath.split("/").pop()!, directory:false, sourceStamp:"stamp", size:1,modifiedMs:null,problem:null,conflict:null});
const row = { id: 4, name: "brief.md", documentId: 4, projectId: 7, managedPath: "/project/brief.md", expectedVersionNumber: 3 };
function Panel({ baseline = 3, tree = false, owner = 7, bound = false }: { bound?:boolean; baseline?: number; tree?: boolean; owner?: number | null }) {
  const root = useRef<HTMLDivElement>(null);
  return <><div ref={root} data-testid="surface" data-file-drop-add><div data-testid="row" data-file-selection-key="file:brief.md" data-file-selection-kind="file" data-file-selection-path="brief.md" data-file-drop-target={JSON.stringify({ ...row, expectedVersionNumber: baseline, projectId: owner })} className={tree ? "tree" : "list"}><span data-file-drop-update>brief.md</span></div><button data-file-drop-block><span data-file-drop-directory="docs">复制到此目录</span></button><div data-testid="blank">Blank</div><div data-file-drop-add data-file-drop-move>移入…</div><div data-file-internal-target="docs">移动到目录</div>
    <FileDropSurface binding={bound ? {workspaceId:"w",generation:"g"} : undefined} workspaceRoot="/workspace" projectId={owner} elementRef={root} /></div></>;
}
function setup(props = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><Panel {...props} /></QueryClientProvider>);
}
const transfer = (paths = ["/source/new.md"]) => ({ types: ["Files"], files: paths.map(path => ({ path })), getData: () => "" });
const enter = (element: HTMLElement) => {
  if (element.matches("[data-file-drop-update]") && !element.closest("[data-file-dragging]")) {
    fireEvent.dragOver(element.parentElement!, { dataTransfer: transfer() });
  }
  fireEvent.dragOver(element, { dataTransfer: transfer() });
};
async function settle() { await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); }); }
beforeEach(() => {
  inspect.mockReset().mockImplementation(async (_binding,_owner,_parent,paths:string[]) => ({parentIdentity:"root",entries:paths.map(plainEntry)}));
  listeners.length = 0;
  native.agent.mockImplementation(async (_command, args) => ({ apiVersion: 1, requestId: args.input.requestId, ok: true, data: null }));
  vi.useFakeTimers(); native.agent.mockClear(); native.ipc.mockReset(); native.binding.mockClear(); useFeedbackStore.setState({ toasts: [] });
  native.ipc.mockImplementation(async command => command === "file_drop_prepare" ? { intentId: "intent" }
    : { documentId: 4, versionNumber: 4, contentHash: "hash", noChange: false, cleanupWarning: null });
});
const originalHitTest = document.elementFromPoint;
afterEach(() => {
  vi.useRealTimers(); Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: originalHitTest });
});
it("requires a committed explicit update hint and captures the displayed target before updating", async () => {
  setup(); enter(screen.getByText("brief.md"));
  expect(screen.getByText(/更新此文件版本/)).toBeVisible();
  fireEvent.drop(screen.getByText("brief.md"), { dataTransfer: transfer() }); await settle();
  expect(native.ipc.mock.calls[0]).toEqual(["file_drop_prepare", { binding: { workspaceId: "w", generation: "g" }, requestId: expect.any(String), sourceDisposition: "copy", sourcePath: "/source/new.md",
    target: { kind: "update", documentId: 4, projectId: 7, managedPath: "/project/brief.md", expectedVersionNumber: 3 } }]);
  expect(native.agent.mock.calls[0][0]).toBe("file_editors_flush");
});
it("shows the add hint over blank content and creates a Workspace File", async () => {
  setup({ owner: null }); enter(screen.getByTestId("blank"));
  expect(screen.getByText("复制到 工作区，源文件保留")).toBeVisible();
  fireEvent.drop(screen.getByTestId("blank"), { dataTransfer: transfer() }); await settle();
  expect(native.ipc.mock.calls[0][1].target).toEqual({ kind: "copy_to", owner: null, name: "new.md", sourceStamp:"stamp", parentRelative:"", parentIdentity:"root" });
});
it("limits main capture to File surfaces and leaves editor/settings handlers intact", async () => {
  const received = vi.fn();
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><Panel /><main className="workspace-content-main"><section onDrop={received}>Settings</section><div className="project-content__file-page"><div className="markdown-file-content" onDrop={received}>Editor</div></div></main></QueryClientProvider>);
  for (const text of ["Settings", "Editor"]) fireEvent.drop(screen.getByText(text), { dataTransfer: transfer() });
  await settle();
  expect(received).toHaveBeenCalledTimes(2);
  expect(native.ipc).not.toHaveBeenCalled();
});
it("rejects update drop before its prompt commits", async () => {
  setup(); const element = screen.getByText("brief.md");
  act(() => { enter(element); fireEvent.drop(element, { dataTransfer: transfer() }); });
  await settle(); expect(native.ipc).not.toHaveBeenCalled();
});
it.each(["leave", "scroll", "resize", "layout"])("revokes a committed target after %s and requires another hover", async reason => {
  setup(); const element = screen.getByText("brief.md"); enter(element);
  act(() => vi.advanceTimersByTime(750));
  expect(screen.getByText(/更新此文件版本/)).toBeVisible();
  if (reason === "leave") fireEvent.dragLeave(element, { relatedTarget: null, dataTransfer: transfer() });
  if (reason === "scroll") fireEvent.scroll(screen.getByTestId("surface"));
  if (reason === "resize") fireEvent(window, new Event("resize"));
  if (reason === "layout") { element.parentElement!.className = "moved"; await settle(); }
  expect(screen.queryByText(/更新此文件版本/)).toBeNull();
  fireEvent.drop(element, { dataTransfer: transfer() }); await settle();
  expect(native.ipc).not.toHaveBeenCalled();
});
it("keeps the first displayed baseline through a background metadata refresh", async () => {
  const client = new QueryClient();
  const component = (baseline: number) => <QueryClientProvider client={client}><Panel baseline={baseline} /></QueryClientProvider>;
  const view = render(component(3)); enter(screen.getByText("brief.md"));
  act(() => vi.advanceTimersByTime(500)); view.rerender(component(9)); enter(screen.getByText("brief.md"));
  act(() => vi.advanceTimersByTime(250));
  expect(screen.getByText(/brief.md · v3/)).toBeVisible();
  fireEvent.drop(screen.getByText("brief.md"), { dataTransfer: transfer() }); await settle();
  expect(native.ipc.mock.calls[0][1].target.expectedVersionNumber).toBe(3);
});
it.each(["tree", "owner"])("revokes the old target on a %s switch", async reason => {
  const client = new QueryClient();
  const component = (changed: boolean) => <QueryClientProvider client={client}><Panel tree={reason === "tree" && changed} owner={reason === "owner" && changed ? null : 7} /></QueryClientProvider>;
  const view = render(component(false)); enter(screen.getByText("brief.md")); act(() => vi.advanceTimersByTime(750));
  view.rerender(component(true)); await settle();
  expect(screen.queryByText(/更新此文件版本/)).toBeNull();
  fireEvent.drop(screen.getByText("brief.md"), { dataTransfer: transfer() }); await settle();
  expect(native.ipc).not.toHaveBeenCalled();
});
it.each(["multiple", "incompatible"])("rejects %s sources at a ready row without native mutation", async reason => {
  setup(); enter(screen.getByText("brief.md")); act(() => vi.advanceTimersByTime(750));
  fireEvent.drop(screen.getByText("brief.md"), { dataTransfer: transfer(reason === "multiple" ? ["/a.md", "/b.md"] : ["/a.pdf"]) }); await settle();
  expect(native.ipc).not.toHaveBeenCalled(); expect(native.agent).not.toHaveBeenCalled();
  expect(useFeedbackStore.getState().toasts[0].detail).toContain(reason === "multiple" ? "一次只能" : "格式不兼容");
});
it("consumes duplicate DOM drops once and retains each success, failure and cleanup warning", async () => {
  native.ipc.mockImplementation(async (command, args) => {
    if (command === "file_drop_prepare") { if (args.sourcePath === "/bad.md") throw { code: "IO_FAILED", message: "target failed" }; return { intentId: args.sourcePath }; }
    return { documentId: 4, versionNumber: 3, contentHash: "h", noChange: true, cleanupWarning: "源回收失败，原文件保留", oldSessionsClosed: false };
  });
  setup(); const blank = screen.getByTestId("blank"); enter(blank);
  const dataTransfer = transfer(["/a.md", "/bad.md"]);
  fireEvent.drop(blank, { dataTransfer }); fireEvent.drop(blank, { dataTransfer }); await settle();
  expect(native.ipc.mock.calls.filter(([command]) => command === "file_drop_prepare")).toHaveLength(2);
  expect(native.ipc.mock.calls.filter(([command]) => command === "file_drop_commit")).toHaveLength(1);
  expect(useFeedbackStore.getState().toasts).toHaveLength(1);
  expect(useFeedbackStore.getState().toasts[0].tone).toBe("error");
  fireEvent.click(screen.getByRole("button", {name:"查看拖入结果"}));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("源回收失败");
  expect(dialog).toHaveTextContent("v3");
  expect(dialog).toHaveTextContent("bad.md");
  expect(dialog).toHaveTextContent("target failed");
  expect(screen.queryByRole("button", {name:"重试确认"})).toBeNull();
});
it("retries an uncertain response from its original batch without new request or cleanup identity", async () => {
  let attempts = 0;
  native.ipc.mockImplementation(async command => {
    if (command === "file_drop_prepare") return { intentId: "frozen" };
    if (++attempts === 1) throw new Error("lost response");
    return { documentId: 4, versionNumber: 1, contentHash: "h", noChange: false, cleanupWarning: null, oldSessionsClosed: false };
  });
  setup(); enter(screen.getByTestId("blank")); fireEvent.drop(screen.getByTestId("blank"), { dataTransfer: transfer() }); await settle();
  const retry = useFeedbackStore.getState().toasts.find(toast => toast.action)?.action;
  expect(retry?.label).toBe("重试确认");
  retry!.onClick(); await settle();
  expect(native.ipc.mock.calls[2]).toEqual(native.ipc.mock.calls[1]);
  expect(native.ipc.mock.calls.filter(([command]) => command === "file_drop_prepare")).toHaveLength(1);
});

it("uses native CSS hit coordinates once, preserves the target across repeated over and ignores DOM/native duplicates", async () => {
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {} });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
  setup(); const element = screen.getByText("brief.md");
  const hitTest = vi.fn(() => element.closest("[data-file-dragging]") ? element : element.parentElement!);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hitTest });
  await settle(); expect(listeners).toHaveLength(1);
  const payload = { type: "over", position: { x: 80, y: 120 } };
  await act(async () => { await listeners[0]({ payload }); });
  act(() => vi.advanceTimersByTime(500));
  await act(async () => { await listeners[0]({ payload }); });
  act(() => vi.advanceTimersByTime(250));
  expect(screen.getByText(/更新此文件版本/)).toBeVisible();
  const drop = { payload: { type: "drop", position: payload.position, paths: ["/external/new.md"] } };
  await act(async () => {
    const first = listeners[0](drop); const duplicate = listeners[0](drop);
    fireEvent.drop(element, { dataTransfer: transfer() });
    await Promise.all([first, duplicate]);
  });
  expect(hitTest).toHaveBeenCalledWith(40, 60);
  expect(native.ipc.mock.calls.filter(([command]) => command === "file_drop_prepare")).toHaveLength(1);
  expect(native.ipc.mock.calls[0][1].target).toMatchObject({ kind: "update", expectedVersionNumber: 3 });
});
it("cancels before native prepare if owner changes while acquiring the Workspace binding", async () => {
  let resolve!: (binding: { workspaceId: string; generation: string }) => void;
  native.binding.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const client = new QueryClient();
  const component = (owner: number | null) => <QueryClientProvider client={client}><Panel owner={owner} /></QueryClientProvider>;
  const view = render(component(7)); enter(screen.getByTestId("blank")); fireEvent.drop(screen.getByTestId("blank"), { dataTransfer: transfer() });
  view.rerender(component(null)); await act(async () => resolve({ workspaceId: "w", generation: "g" })); await settle();
  expect(native.ipc).not.toHaveBeenCalled();
});

it.each(["data-file-drop-target", "data-file-selection-key", "data-file-drop-block"])("rejects a non-update row marked %s while keeping explicit landing affordances", async attribute => {
  setup(); const blank = screen.getByTestId("blank"); blank.setAttribute(attribute, attribute === "data-file-drop-target" ? JSON.stringify(row) : "");
  enter(blank); expect(screen.getByTestId("surface")).toHaveAttribute("data-file-dragging");
  fireEvent.drop(blank, { dataTransfer: transfer() }); await settle();
  expect(native.ipc).not.toHaveBeenCalled(); expect(screen.getByTestId("surface")).not.toHaveAttribute("data-file-dragging");
});
it("never converts a lost explicit update target to a new file", async () => {
  setup(); enter(screen.getByText("brief.md"));
  fireEvent.scroll(screen.getByTestId("surface"));
  fireEvent.drop(screen.getByTestId("blank"), { dataTransfer: transfer() }); await settle();
  expect(native.ipc).not.toHaveBeenCalled();
});
it("rejects a whole-row hit without an explicit update affordance", async () => {
  setup(); const rowElement = screen.getByText("brief.md").parentElement!;
  enter(rowElement); expect(screen.queryByText(/更新此文件版本/)).toBeNull();
  fireEvent.drop(rowElement, { dataTransfer: transfer() }); await settle(); expect(native.ipc).not.toHaveBeenCalled();
});

it("requires a fresh copy hover after the destination changes", async () => {
  const client = new QueryClient();
  const component = (owner: number | null) => <QueryClientProvider client={client}><Panel owner={owner} /></QueryClientProvider>;
  const view = render(component(7));
  enter(screen.getByTestId("blank"));
  view.rerender(component(null));
  fireEvent.drop(screen.getByTestId("blank"), { dataTransfer: transfer() });
  await settle();
  expect(native.ipc).not.toHaveBeenCalled();
});

it("can dismiss the toast, switch views and retry the original uncertain receipt without recopying successful files", async () => {
  const client = new QueryClient();
  const panel = (tree: boolean) => <QueryClientProvider client={client}><Panel key={String(tree)} tree={tree}/></QueryClientProvider>;
  const rendered = render(panel(false));
  let lost = true;
  native.ipc.mockImplementation(async (command, args) => {
    if (command === "file_drop_prepare") return {intentId: args.sourcePath};
    if (args.intentId === "/b.md" && lost) { lost = false; throw new Error("回执超时"); }
    return {documentId:4,versionNumber:2,contentHash:"hash",noChange:false,cleanupWarning:null,oldSessionsClosed:false};
  });
  enter(screen.getByTestId("blank")); fireEvent.drop(screen.getByTestId("blank"), { dataTransfer: transfer(["/a.md","/b.md"]) });
  await settle();
  act(() => useFeedbackStore.setState({toasts:[]}));
  rendered.rerender(panel(true)); await settle();
  const open = () => fireEvent.click(screen.getByRole("button", { name:"查看拖入结果" }));
  open();
  expect(screen.getByRole("dialog")).toHaveTextContent("回执超时");
  fireEvent.keyDown(document, { key:"Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  open();
  fireEvent.click(screen.getByRole("button", {name:"重试确认"})); await settle();
  expect(native.ipc.mock.calls.filter(([op]) => op === "file_drop_prepare")).toHaveLength(2);
  const commits = native.ipc.mock.calls.filter(([op]) => op === "file_drop_commit");
  expect(commits).toHaveLength(3); expect(commits[2]).toEqual(commits[1]);
  expect(screen.queryByRole("button", {name:"重试确认"})).toBeNull();
  expect(screen.getByRole("dialog")).not.toHaveTextContent("回执超时");
  fireEvent.click(screen.getByRole("button", {name:"清除已完成记录"}));
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(screen.queryByRole("button", {name:"查看拖入结果"})).toBeNull();
});

it("never replays a retained batch in a reopened workspace", async () => {
  native.ipc.mockRejectedValue(new Error("offline"));
  setup(); enter(screen.getByTestId("blank")); fireEvent.drop(screen.getByTestId("blank"), {dataTransfer:transfer()}); await settle();
  native.binding.mockResolvedValueOnce({workspaceId:"w",generation:"other"});
  fireEvent.click(screen.getByRole("button", {name:"查看拖入结果"}));
  fireEvent.click(screen.getByRole("button", {name:"重试确认"})); await settle();
  expect(native.ipc).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("clearing reports retains pending requests and a refresh retry never copies twice", async () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries").mockRejectedValueOnce(new Error("无法刷新列表")).mockResolvedValue(undefined);
  render(<QueryClientProvider client={client}><Panel /></QueryClientProvider>);
  enter(screen.getByTestId("blank")); fireEvent.drop(screen.getByTestId("blank"), {dataTransfer:transfer()}); await settle();
  fireEvent.click(screen.getByRole("button", {name:"查看拖入结果"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("列表刷新失败");
  fireEvent.click(screen.getByRole("button", {name:"清除已完成记录"}));
  await act(async () => vi.advanceTimersByTimeAsync(1));
  fireEvent.click(screen.getByRole("button", {name:"重试刷新"})); await settle();
  expect(invalidate).toHaveBeenCalledTimes(4);
  expect(native.ipc).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("dialog")).not.toHaveTextContent("列表刷新失败");
  expect(useFeedbackStore.getState().toasts.some(toast => toast.tone === "error")).toBe(false);
});

it("retains a failed editor release after the toast closes and only retries release", async () => {
  let failed = false;
  native.agent.mockImplementation(async (command, args) => {
    if (command === "file_editors_release" && !failed) { failed = true; throw new Error("release failed"); }
    return {apiVersion:1,requestId:args.input.requestId,ok:true,data:null};
  });
  setup(); enter(screen.getByText("brief.md")); fireEvent.drop(screen.getByText("brief.md"), { dataTransfer:transfer() }); await settle();
  act(() => useFeedbackStore.setState({ toasts:[] }));
  fireEvent.click(screen.getByRole("button", {name:"查看拖入结果"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("release failed");
  fireEvent.click(screen.getByRole("button", {name:"重试确认"})); await settle();
  expect(native.agent.mock.calls.map(([name]) => name)).toEqual(["file_editors_flush","file_editors_release","file_editors_release"]);
  expect(native.ipc).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", {name:"重试确认"})).toBeNull();
});

it("can retry the receipt list after workspace lookup fails during a view change", async () => {
  const client = new QueryClient();
  const panel = (tree:boolean) => <QueryClientProvider client={client}><Panel key={String(tree)} tree={tree}/></QueryClientProvider>;
  native.ipc.mockRejectedValueOnce(new Error("先前丢失响应"));
  const rendered = render(panel(false));
  enter(screen.getByTestId("blank")); fireEvent.drop(screen.getByTestId("blank"), {dataTransfer:transfer()}); await settle();
  native.binding.mockRejectedValueOnce(new Error("目录离线"));
  rendered.rerender(panel(true)); await settle();
  expect(screen.queryByRole("button", {name:"查看拖入结果"})).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"重试读取拖入结果"})); await settle();
  fireEvent.click(screen.getByRole("button", {name:"查看拖入结果"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("先前丢失响应");
  expect(native.ipc).toHaveBeenCalledTimes(1);
});

it("does not refresh a newly selected owner on late drop completion", async () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  let finish!: () => void;
  native.ipc.mockImplementationOnce(async () => ({intentId:"first"})).mockImplementationOnce(() =>
    new Promise(resolve => { finish = () => resolve({documentId:4,versionNumber:1,noChange:false,cleanupWarning:null}); }));
  const panel = (owner:number) => <QueryClientProvider client={client}><Panel owner={owner}/></QueryClientProvider>;
  const rendered = render(panel(7));
  enter(screen.getByTestId("blank")); fireEvent.drop(screen.getByTestId("blank"), {dataTransfer:transfer()}); await settle();
  rendered.rerender(panel(8)); await act(async () => finish()); await settle();
  expect(invalidate).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", {name:"查看拖入结果"})).toBeNull();
});

it("binds the explicit folder hint and invalidates it on scroll instead of copying to root",async()=>{
  setup();
  const zone=screen.getByText("复制到此目录");
  enter(zone.parentElement!); enter(zone);
  expect(screen.getByRole("status")).toHaveTextContent("项目/docs");
  fireEvent.scroll(screen.getByTestId("surface"));
  fireEvent.drop(screen.getByTestId("blank"),{dataTransfer:transfer()});await settle();
  expect(inspect).not.toHaveBeenCalled();
  enter(zone.parentElement!); enter(zone);
  fireEvent.drop(zone,{dataTransfer:transfer()});await settle();
  expect(inspect).toHaveBeenCalledWith(expect.anything(),7,"docs",["/source/new.md"],false);
  expect(native.ipc.mock.calls[0][1].target.parentRelative).toBe("docs");
});
it("closes an in-flight check and never writes after the dismissed result arrives", async()=>{
  setup();
  let finish!:()=>void;
  inspect.mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve({parentIdentity:"root",entries:[plainEntry("/new.md")]});}));
  const blank=screen.getByTestId("blank");
  enter(blank);fireEvent.drop(blank,{dataTransfer:transfer()});await settle();
  await act(async()=>vi.advanceTimersByTimeAsync(500));
  fireEvent.click(screen.getByText("取消"));await act(async()=>finish());await settle();
  expect(native.ipc).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("recovers from inspection failure and updates a conflict only after explicit version confirmation",async()=>{
  setup();
  const {id:_,name:__,...baseline}=row;
  inspect.mockRejectedValueOnce(new Error("网络盘不可用")).mockResolvedValueOnce({parentIdentity:"root",entries:[{
    ...plainEntry("/source/brief.md"),conflict:{suggestedName:"brief (2).md",reason:"目标同名",size:5,modifiedMs:null,update:{kind:"update",...baseline}}
  }]});
  const blank=screen.getByTestId("blank");
  enter(blank);fireEvent.drop(blank,{dataTransfer:transfer(["/source/brief.md"])});await settle();
  expect(screen.getByRole("alert")).toHaveTextContent("网络盘不可用");
  fireEvent.click(screen.getByText("重新检查"));await settle();
  expect(screen.getByRole("radio",{name:"保留两份"})).toBeChecked();
  expect(native.ipc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio",{name:/更新现有文件/}));
  fireEvent.click(screen.getByText("确认更新 1 个文件"));await settle();
  expect(native.ipc.mock.calls[0][1]).toMatchObject({sourceStamp:"stamp",target:{kind:"update",expectedVersionNumber:3}});
});
it("rechecks only the failed item after another process occupies its destination", async()=>{
  setup();
  native.ipc.mockRejectedValueOnce({code:"REVISION_CONFLICT",message:"目标已占用"});
  const blank=screen.getByTestId("blank");
  enter(blank);fireEvent.drop(blank,{dataTransfer:transfer(["/a","/b"])});await settle();
  fireEvent.click(screen.getByText("查看拖入结果"));
  fireEvent.click(screen.getByText("重新检查此项"));await settle();
  expect(inspect).toHaveBeenLastCalledWith(expect.anything(),7,"",["/a"],false);
  expect(screen.getByRole("dialog")).toHaveTextContent("确认复制文件");
  fireEvent.click(screen.getByText("确认复制"));await settle();
  expect(native.ipc.mock.calls.filter(([cmd])=>cmd==="file_drop_prepare").map(([,args])=>args.sourcePath)).toEqual(["/a","/b","/a"]);
});

it("can stop a batch, close progress, and continue without repeating its completed copy",async()=>{
  setup();
  let finish!:()=>void;
  native.ipc.mockImplementationOnce(async()=>({intentId:"one"})).mockImplementationOnce(()=>new Promise(resolve=>{
    finish=()=>resolve({versionNumber:1,documentId:1,noChange:false,cleanupWarning:null});
  }));
  const blank=screen.getByTestId("blank");
  enter(blank);fireEvent.drop(blank,{dataTransfer:transfer(["/one","/two"])});await settle();
  fireEvent.click(screen.getByRole("button",{name:"查看拖入结果"}));
  fireEvent.click(screen.getByText("暂停后续复制"));
  fireEvent.keyDown(document,{key:"Escape"});
  await act(async()=>finish());await settle();
  expect(native.ipc).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button",{name:"查看拖入结果"}));
  fireEvent.click(screen.getByText("继续复制剩余 1 项"));await settle();
  expect(native.ipc.mock.calls.filter(([cmd])=>cmd==="file_drop_prepare").map(([,args])=>args.sourcePath)).toEqual(["/one","/two"]);
  expect(screen.queryByText(/继续复制剩余/)).toBeNull();
});

function internalDrag() {
  const target=screen.getByText("移动到目录");
  Object.defineProperty(document,"elementFromPoint",{configurable:true,value:()=>target});
  for (const type of ["pointerdown","pointermove","pointerup"]) {
    const event=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:type==="pointerdown"?0:20});
    Object.defineProperty(event,"pointerId",{value:3});
    fireEvent(type==="pointerdown"?screen.getByTestId("row"):target,event);
  }
}
const moveInput={documentId:4,expectedVersionNumber:3,sourceRelative:"brief.md"};
const planned={source:moveInput,problem:null,renamed:true,operation:{
  sourceRelative:"brief.md",targetRelative:"docs/brief (2).md",expectedVersionNumber:3,expectedContentHash:"hash",
  object:{workspaceId:"w",scope:{kind:"project",projectId:7},id:"4",kind:"file"},generation:"g",
  sourceParentIdentity:"root",targetParentIdentity:"docs",sourceStamp:"stamp"
}};
it("reviews an internal move, cancels, retries a rejected target then recovers a lost receipt without importing",async()=>{
  setup();
  native.ipc.mockResolvedValueOnce([planned]);
  internalDrag();await settle();
  expect(native.ipc.mock.calls[0]).toEqual(["file_move_plan",expect.objectContaining({owner:7,parentRelative:"docs",sources:[moveInput]})]);
  expect(screen.getByRole("dialog")).toHaveTextContent("docs/brief (2).md");
  fireEvent.click(screen.getByText("取消"));await settle();
  expect(native.ipc).toHaveBeenCalledTimes(1);
  native.ipc.mockResolvedValueOnce([planned]).mockRejectedValueOnce({code:"REVISION_CONFLICT",message:"同名项刚出现"});
  internalDrag();await settle();
  fireEvent.click(screen.getByRole("button",{name:"确认移动 1 个文件"}));await settle();
  fireEvent.click(screen.getByRole("button",{name:"查看拖入结果"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("同名项刚出现");
  native.ipc.mockResolvedValueOnce([planned]).mockRejectedValueOnce(new Error("回执超时"));
  fireEvent.click(screen.getByText("重新检查此项"));await settle();
  fireEvent.click(screen.getByText("确认移动 1 个文件"));await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"查看拖入结果"}));
  native.ipc.mockResolvedValueOnce({versionNumber:3,relativePath:"docs/brief (2).md"});
  fireEvent.click(screen.getByText("重试确认"));await settle();
  const moves=native.ipc.mock.calls.filter(([cmd])=>cmd==="file_move_reviewed");
  expect(moves).toHaveLength(3);
  expect(moves[2]).toEqual(moves[1]);
  expect(screen.getByRole("dialog")).toHaveTextContent("已移动 · 保留 v3");
  expect(inspect).not.toHaveBeenCalled();
});
it("keeps external move distinct from copy and requires confirmation before recycling",async()=>{
  setup();
  const zone=screen.getByText("移入…");
  const plan={parentIdentity:"root",entries:[{...plainEntry("/source/new.md"),canMove:true,moveProof:"proof"}]};
  inspect.mockResolvedValue(plan);
  enter(screen.getByTestId("blank")); enter(zone);
  expect(screen.getByRole("status")).toHaveTextContent("回收站");
  fireEvent.drop(zone,{dataTransfer:transfer()});await settle();
  expect(screen.getByRole("dialog")).toHaveTextContent("回收站");
  fireEvent.keyDown(document,{key:"Escape"});await settle();
  expect(native.ipc).not.toHaveBeenCalled();
  enter(screen.getByTestId("blank")); enter(zone); fireEvent.drop(zone,{dataTransfer:transfer()});await settle();
  native.ipc.mockResolvedValueOnce({intentId:"m"}).mockResolvedValueOnce({versionNumber:1,noChange:false,cleanupWarning:"未能回收，已保留源文件"});
  fireEvent.click(screen.getByRole("button",{name:"确认移入 1 个文件"}));await settle();
  expect(native.ipc.mock.calls[0][1]).toMatchObject({sourceDisposition:"move",moveProof:"proof"});
  fireEvent.click(screen.getByRole("button",{name:"查看拖入结果"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("未能回收，已保留源文件");
  expect(screen.queryByText("重试确认")).toBeNull();
});
it("does not fall back to copying or recycling when the external move hover changed at drop",async()=>{
  setup();const zone=screen.getByText("移入…"),blank=screen.getByTestId("blank");
  enter(blank);fireEvent.drop(zone,{dataTransfer:transfer()});await settle();
  enter(blank);enter(zone);fireEvent.drop(blank,{dataTransfer:transfer()});await settle();
  expect(inspect).not.toHaveBeenCalled();
  expect(native.ipc).not.toHaveBeenCalled();
});

it("can retry interrupted move lookup, inspect a recovered source and close or clear without resubmitting",async()=>{
  native.ipc.mockRejectedValueOnce(new Error("记录被占用")).mockResolvedValueOnce({
    external:[{intentId:"prior",sourcePath:"/external/old.md",result:{versionNumber:3,noChange:false,cleanupWarning:"已归还原位置"}}],
    internal:[{requestId:"pending",sourcePath:"source.md",destination:"docs/source.md",versionNumber:4,error:null,pending:false}],
  });
  setup({bound:true});await settle();
  fireEvent.click(screen.getByText("重试读取移动恢复记录"));await settle();
  fireEvent.click(screen.getByRole("button",{name:"查看拖入结果"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("/external/old.md");
  expect(screen.getByRole("dialog")).toHaveTextContent("已归还原位置");
  expect(screen.getByRole("dialog")).toHaveTextContent("已移动 · 保留 v4");
  fireEvent.keyDown(document,{key:"Escape"});
  fireEvent.click(screen.getByRole("button",{name:"查看拖入结果"}));
  fireEvent.click(screen.getByText("清除已完成记录"));await act(async()=>vi.advanceTimersByTimeAsync(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(native.ipc.mock.calls.map(([cmd])=>cmd)).toEqual(["file_drop_recover_interrupted","file_drop_recover_interrupted"]);
});
it("retains copy-only after leaving the target picker and rechecking an external move",async()=>{
  setup();
  inspect.mockResolvedValue({parentIdentity:"root",entries:[{...plainEntry("/source/new.md"),canMove:true,moveProof:"proof"}]});
  const zone=screen.getByText("移入…");
  enter(zone);fireEvent.drop(zone,{dataTransfer:transfer()});await settle();
  fireEvent.click(screen.getByLabelText("改为仅复制，保留所有原件"));
  fireEvent.click(screen.getByText("更改目录"));
  fireEvent.click(screen.getByText("取消"));await settle();
  fireEvent.click(screen.getByText("重新检查"));await settle();
  fireEvent.click(screen.getByText("确认复制"));await settle();
  expect(native.ipc.mock.calls[0][1].sourceDisposition).toBe("copy");
  expect(native.ipc.mock.calls[0][1]).not.toHaveProperty("moveProof");
});
