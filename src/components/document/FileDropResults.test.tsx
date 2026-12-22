import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FileDropResults, type FileDropReport } from "./FileDropResults";
const result = { documentId: 1, versionNumber: 3, contentHash: "h", noChange: false, oldSessionsClosed: false, cleanupWarning: null };
const batch: FileDropReport = { id: "one", busy: false, outcomes: [
  { sourcePath: "/source/created.md", status: "success", result },
  { sourcePath: "/source/same.md", status: "success", result: { ...result, noChange: true, cleanupWarning: "源文件保留" } },
  { sourcePath: "/source/rejected.md", status: "error", error: new Error("格式不兼容"), uncertain: false },
  { sourcePath: "/source/pending.md", status: "error", error: new Error("回执丢失"), uncertain: true },
] };
it("renders nothing without batches and opens retained per-file outcomes on demand", () => {
  const view = render(<FileDropResults batches={[]} onRetry={() => {}} onClear={() => {}} />); expect(view.container).toBeEmptyDOMElement();
  view.rerender(<FileDropResults batches={[batch]} onRetry={() => {}} onClear={() => {}} />); expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看拖入结果" }));
  const dialog = screen.getByRole("dialog", { name: "拖入结果" }); expect(dialog).toBeVisible();
  expect(within(dialog).getByText("created.md")).toBeVisible(); expect(within(dialog).getByText("/source/created.md")).toBeVisible();
  expect(within(dialog).getByText("已复制 · v3")).toBeVisible(); expect(within(dialog).getByText("内容未变化 · 保留 v3")).toBeVisible();
  expect(within(dialog).getByText(/格式不兼容/)).toBeVisible(); expect(within(dialog).getByText(/回执丢失/)).toBeVisible(); expect(within(dialog).getByText("清理提醒：源文件保留")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" })); expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看拖入结果" })); expect(screen.getByText("pending.md")).toBeVisible();
});
it("retries eligible batches by identity, disables busy retry and permits closing", () => {
  const retry = vi.fn(), clear = vi.fn(); const view = render(<FileDropResults batches={[batch]} onRetry={retry} onClear={clear} />);
  fireEvent.click(screen.getByRole("button", { name: "查看拖入结果" })); fireEvent.click(screen.getByRole("button", { name: "重试确认" })); expect(retry).toHaveBeenCalledWith("one");
  view.rerender(<FileDropResults batches={[{ ...batch, busy: true }]} onRetry={retry} onClear={clear} />);
  expect(screen.getByRole("button", { name: "重试确认" })).toBeDisabled(); fireEvent.click(screen.getByRole("button", { name: "清除已完成记录" })); expect(clear).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" })); expect(screen.queryByRole("dialog")).toBeNull();
});
it("offers release and batch-error retries but no retry for a definitive rejection", () => {
  const reports: FileDropReport[] = [
    { id: "rejected", busy: false, outcomes: [batch.outcomes[2]] },
    { id: "release", busy: false, outcomes: [{ sourcePath: "/ok.md", status: "success", result, releaseError: new Error("释放失败") }] },
    { id: "refresh", busy: false, outcomes: [], error: "列表刷新失败" },
  ];
  render(<FileDropResults batches={reports} onRetry={() => {}} onClear={() => {}} />); fireEvent.click(screen.getByRole("button", { name: "查看拖入结果" }));
  expect(screen.getAllByRole("button", { name: "重试确认" })).toHaveLength(1); expect(screen.getByRole("button", {name:"重试刷新"})).toBeEnabled(); expect(screen.getByText(/释放失败/)).toBeVisible(); expect(screen.getByText("列表刷新失败")).toBeVisible();
  expect(screen.getByRole("region", { name: "拖入批次结果" }).parentElement).toHaveClass("home-side__list-frame");
  expect(screen.getByRole("button", { name: "查看拖入结果" })).toHaveAttribute("data-file-drop-block");
});
it("does not automatically reopen the dialog for a new batch after clearing all records", () => {
  const view = render(<FileDropResults batches={[batch]} onRetry={() => {}} onClear={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "查看拖入结果" }));
  view.rerender(<FileDropResults batches={[]} onRetry={() => {}} onClear={() => {}} />); expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<FileDropResults batches={[{ ...batch, id: "new" }]} onRetry={() => {}} onClear={() => {}} />); expect(screen.queryByRole("dialog")).toBeNull();
});

it("identifies a recycled original and never claims a failed cleanup succeeded",()=>{
  const rows:FileDropReport={...batch,action:"移入",outcomes:[
    {sourcePath:"/source/a.md",status:"success",moveRequested:true,result:{...result,recycleName:"移入-id-a.md"}},
    {sourcePath:"/source/b.md",status:"success",moveRequested:true,result:{...result,recycleName:"移入-id-b.md",cleanupWarning:"原件保留"}},
  ]};
  render(<FileDropResults batches={[rows]} onRetry={vi.fn()} onClear={vi.fn()}/>);
  fireEvent.click(screen.getByRole("button",{name:"查看拖入结果"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("回收站中查找 · 移入-id-a.md");
  expect(screen.getByRole("dialog")).not.toHaveTextContent("移入-id-b.md");
});
