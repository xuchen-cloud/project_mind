import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FileDropPreview } from "./FileDropPreview";
import type { FileDropPlan } from "../../services/fileDropPlanApi";
const entry = (relativePath: string, extra = {}) => ({ sourcePath: `/source/${relativePath}`, relativePath, directory: false, sourceStamp: "stamp", size: 123, modifiedMs: null, problem: null, conflict: null, ...extra });
const conflict = { suggestedName: "notes (2)", reason: "目标已存在", size: 456, modifiedMs: 1700000000000, update: null };
const plan: FileDropPlan = { parentIdentity: "parent", entries: [entry("notes", { directory: true, conflict }), entry("notes/a.md"), entry("file.md", { conflict: { ...conflict, suggestedName: "file (2).md", update: { kind: "update", documentId: 4, projectId: 7, managedPath: "/target/file.md", expectedVersionNumber: 3 } } }), entry("bad.txt", { problem: "无法读取" })] };
it("defaults to keeping both, follows directory choices and always skips problems", () => {
  const confirm = vi.fn(); render(<FileDropPreview parentLabel="项目/资料" plan={plan} onCancel={() => {}} onRecheck={() => {}} onConfirm={confirm} />);
  expect(screen.getByText(/源文件不会删除/)).toBeVisible(); expect(screen.getByText(/总计 4 项/)).toBeVisible(); expect(screen.getByText(/跳过 1 项/)).toBeVisible();
  expect(screen.getByText("notes (2)/a.md")).toBeVisible(); expect(screen.getByText(/现版 v3/)).toBeVisible();
  fireEvent.click(within(screen.getByRole("group", { name: "notes处理方式" })).getByLabelText("跳过"));
  expect(screen.getByText(/跳过 3 项/)).toBeVisible(); fireEvent.click(screen.getByRole("button", { name: "确认复制" }));
  expect(confirm).toHaveBeenCalledWith({ 0: "skip", 1: "skip", 2: "keep", 3: "skip" });
});
it("permits update only for an explicit file update target and displays comparison metadata", () => {
  const confirm = vi.fn(); render(<FileDropPreview parentLabel="资料" plan={plan} onCancel={() => {}} onRecheck={() => {}} onConfirm={confirm} />);
  expect(screen.getAllByLabelText(/更新现有文件/)).toHaveLength(1);
  fireEvent.click(screen.getByLabelText(/更新现有文件/)); fireEvent.click(screen.getByRole("button", { name: "确认复制并更新 1 个文件" }));
  expect(confirm.mock.calls[0][0][2]).toBe("update"); expect(screen.getAllByText(/123 B/).length).toBeGreaterThan(0); expect(screen.getAllByText(/456 B/).length).toBeGreaterThan(0);
});
it("disables confirmation without executable entries and keeps errors and loading closable", () => {
  const cancel = vi.fn(), recheck = vi.fn(); const view = render(<FileDropPreview parentLabel="资料" onCancel={cancel} onRecheck={recheck} onConfirm={() => {}} />);
  expect(screen.getByRole("status")).toHaveTextContent("正在检查"); expect(screen.getByRole("button", { name: "确认复制" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "关闭对话框" })); expect(cancel).toHaveBeenCalledOnce();
  view.rerender(<FileDropPreview parentLabel="资料" error="目录不可读" onCancel={cancel} onRecheck={recheck} onConfirm={() => {}} />);
  expect(screen.getByRole("alert")).toHaveTextContent("目录不可读"); fireEvent.click(screen.getByRole("button", { name: "重新检查" })); expect(recheck).toHaveBeenCalledOnce();
  fireEvent.keyDown(document, { key: "Escape" }); expect(cancel).toHaveBeenCalledTimes(2);
  view.rerender(<FileDropPreview parentLabel="资料" plan={{ parentIdentity: "p", entries: [entry("bad", { problem: "不支持" })] }} onCancel={cancel} onRecheck={recheck} onConfirm={() => {}} />);
  expect(screen.getByRole("button", { name: "确认复制" })).toBeDisabled();
});
it("copies a conflicting directory as one renamed tree without child merge choices", () => {
  const confirm = vi.fn(); const nested = { ...plan, entries: [plan.entries[0], entry("notes/a.md", { conflict: { ...conflict, suggestedName: "a (2).md" } })] };
  render(<FileDropPreview parentLabel="资料" plan={nested} onCancel={() => {}} onRecheck={() => {}} onConfirm={confirm} />);
  expect(screen.getByText("notes (2)/a.md")).toBeVisible(); expect(screen.queryByRole("group", { name: "notes/a.md处理方式" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "确认复制" })); expect(confirm).toHaveBeenCalledWith({ 0: "keep", 1: "keep" });
});
it("resets choices after a changed recheck plan and disables a fully skipped plan", () => {
  const confirm = vi.fn(); const single = { parentIdentity: "p", entries: [entry("file.md")] };
  const view = render(<FileDropPreview parentLabel="资料" plan={single} onCancel={() => {}} onRecheck={() => {}} onConfirm={confirm} />);
  fireEvent.click(screen.getByLabelText("跳过")); expect(screen.getByRole("button", { name: "确认复制" })).toBeDisabled();
  view.rerender(<FileDropPreview parentLabel="资料" plan={{ ...single, entries: [entry("file.md", { sourceStamp: "new" })] }} onCancel={() => {}} onRecheck={() => {}} onConfirm={confirm} />);
  expect(screen.getByRole("button", { name: "确认复制" })).toBeEnabled(); fireEvent.click(screen.getByRole("button", { name: "取消" }));
});
it("pages a large plan while retaining global choices and jumps directly to an issue", () => {
  const entries = Array.from({ length: 4096 }, (_, index) => entry(`file-${index}.md`, index === 120 ? { problem: "不可读取" } : {}));
  const confirm = vi.fn(); render(<FileDropPreview parentLabel="资料" plan={{ parentIdentity: "p", entries }} onCancel={() => {}} onRecheck={() => {}} onConfirm={confirm} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(50); expect(screen.queryByText(/同名目录整棵/)).toBeNull();
  fireEvent.click(within(screen.getByRole("group", { name: "file-0.md处理方式" })).getByLabelText("跳过"));
  screen.getByRole("region", { name: "复制预检项目" }).scrollTop = 500;
  fireEvent.click(screen.getByRole("button", { name: "下一页" })); expect(screen.getByRole("group", { name: "file-50.md处理方式" })).toBeVisible();
  expect(screen.getByRole("region", { name: "复制预检项目" }).scrollTop).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "定位下个问题或同名项" })); expect(screen.getByText("跳过：不可读取")).toBeVisible(); expect(document.activeElement).toHaveAttribute("data-preview-index", "120");
  fireEvent.click(screen.getByRole("button", { name: "确认复制" })); expect(confirm.mock.calls[0][0][0]).toBe("skip"); expect(Object.keys(confirm.mock.calls[0][0])).toHaveLength(4096);
});
it("isolates identical top-level directory names from different source locations", () => {
  const entries = [entry("notes", { directory: true, sourcePath: "/first/notes", conflict }), entry("notes/a.md", { sourcePath: "/first/notes/a.md" }), entry("notes", { directory: true, sourcePath: "/second/notes", conflict: { ...conflict, suggestedName: "notes (3)" } }), entry("notes/b.md", { sourcePath: "/second/notes/b.md" })];
  const confirm = vi.fn(); render(<FileDropPreview parentLabel="资料" plan={{ parentIdentity: "p", entries }} onCancel={() => {}} onRecheck={() => {}} onConfirm={confirm} />);
  fireEvent.click(within(screen.getAllByRole("group", { name: "notes处理方式" })[0]).getByLabelText("跳过"));
  expect(screen.getByText("notes (3)/b.md")).toBeVisible(); fireEvent.click(screen.getByRole("button", { name: "确认复制" })); expect(confirm).toHaveBeenCalledWith({ 0: "skip", 1: "skip", 2: "keep", 3: "keep" });
});

it("requires explicit copy-only consent for folders and labels mixed move sources separately",()=>{
  const confirm=vi.fn();
  const props={parentLabel:"资料",moveRequested:true,onCancel:vi.fn(),onRecheck:vi.fn(),onConfirm:confirm};
  const view=render(<FileDropPreview {...props} plan={plan}/>);
  expect(screen.getByRole("button",{name:/确认移入 0/})).toBeDisabled();
  view.rerender(<FileDropPreview {...props} plan={{...plan,entries:[...plan.entries,entry("external.md",{canMove:true,moveProof:"proof"})]}}/>);
  expect(screen.getAllByText("仅复制 · 保留原件")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button",{name:"确认移入 1 个文件并复制 3 项"}));
  expect(confirm).toHaveBeenCalledWith(expect.anything(),true);
});

it("explains skipped page resources and leaves unsupported-only plans closable", () => {
  const cancel = vi.fn();
  const mixed = { parentIdentity: "p", entries: [entry("site", { directory: true }), entry("site/index.HTML"), entry("site/style.css", { problem: "不支持此文档格式", noDocuments: true })] };
  const view = render(<FileDropPreview parentLabel="资料" plan={mixed} onCancel={cancel} onRecheck={() => {}} onConfirm={() => {}} />);
  expect(screen.getByText(/图片、样式等资源不会一起导入/)).toBeVisible();
  expect(screen.getByText(/跳过 1 项/)).toBeVisible();
  expect(screen.queryByText(/同名目录/)).toBeNull();
  const recheck = vi.fn();
  view.rerender(<FileDropPreview parentLabel="资料" plan={{ parentIdentity: "p", entries: [entry("pictures", { directory: true, problem: "目录内没有可导入的文档", noDocuments: true }), entry("pictures/image.png", { problem: "不支持此文档格式", noDocuments: true })] }} onCancel={cancel} onRecheck={recheck} onConfirm={() => {}} />);
  expect(screen.getByRole("dialog", { name: "没有可导入的文档" })).toHaveTextContent(/Word.*TXT/);
  expect(screen.queryByRole("button", { name: "确认复制" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  expect(recheck).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(cancel).toHaveBeenCalledOnce();
});
