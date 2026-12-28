import { act, fireEvent, render as baseRender, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useState } from "react";

import { projectMindApi } from "../../services/projectMindApi";
import { TodoInlineContentEditor } from "./TodoInlineContentEditor";

function render(ui: ReactElement) {
  return baseRender(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>,
  );
}

describe("TodoInlineContentEditor", () => {
  it("keeps sentence mentions in place and separates the progress toggle from title editing", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn(), contact = vi.fn().mockResolvedValue(true);
    const view = render(<TodoInlineContentEditor editable onSave={vi.fn()} onOpenContactMention={contact}
      value="请 @[contact:1|林岚] 把方案交给 @[contact:2|方宁]" dueDate="2027-03-15"
      progress={{finished: 5, total: 5, expanded: false, onToggle}} />);
    const meta = view.container.querySelector(".todo-task-meta")!;
    expect(view.container.querySelectorAll("a")).toHaveLength(2);
    expect(meta.querySelectorAll(".todo-contact-avatar")).toHaveLength(1);
    expect(meta.querySelector("time")).toHaveTextContent("3月15日");
    expect(view.container.querySelector(".todo-inline-content > span")).toHaveTextContent("请 @林岚 把方案交给");
    await user.click(meta.querySelector("a")!);
    expect(contact).toHaveBeenCalledWith({contactId: 2, label: "方宁"});
    await user.click(screen.getByRole("button", {name: /已完成 5 \/ 5/}));
    await user.keyboard("{Enter}");
    expect(onToggle).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(view.container.querySelector(".todo-inline-content > span")!);
    expect(screen.getByRole("textbox")).toBeVisible();
  });

  it("preserves an existing contact on text save and cancels edits without changing its association", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const { container } = render(<TodoInlineContentEditor editable onSave={onSave}
      value="请 @[contact:17|林岚] 确认" />);
    await user.click(container.querySelector(".todo-inline-content")!);
    let textbox = screen.getByRole("textbox");
    expect(textbox).toHaveTextContent("请 林岚 确认");
    textbox.firstChild!.textContent = "请尽快 ";
    fireEvent.input(textbox);
    await user.keyboard("{Escape}");
    expect(onSave).not.toHaveBeenCalled();
    expect(container).toHaveTextContent("请 @林岚 确认");
    await user.click(container.querySelector(".todo-inline-content")!);
    textbox = screen.getByRole("textbox");
    textbox.firstChild!.textContent = "请尽快 ";
    fireEvent.input(textbox);
    await user.keyboard("{Enter}");
    expect(onSave).toHaveBeenCalledWith("请尽快 @[contact:17|林岚] 确认");
  });

  it("moves consecutive trailing mentions together and keeps mentions inside sentences inline", () => {
    const props = { editable: true, onSave: vi.fn(), progress: { finished: 0, total: 0, expanded: false, onToggle: vi.fn() } };
    const { container } = render(<>
      <TodoInlineContentEditor {...props} value="复核跨店退款权限 @[contact:2|方宁] @[contact:3|陈星]" />
      <TodoInlineContentEditor {...props} value="请 @[contact:1|林岚] 回复" />
    </>);
    const [trailing, inline] = container.querySelectorAll(".todo-inline-content");
    expect(trailing.querySelectorAll(".todo-task-meta a")).toHaveLength(2);
    expect(trailing.querySelector("span:first-child")).toHaveTextContent(/^复核跨店退款权限$/);
    expect(inline.querySelector(".todo-task-meta")).toBeNull();
    expect(inline.querySelectorAll("a")).toHaveLength(1);
    expect(inline).toHaveTextContent("请 @林岚 回复");
  });

  it("releases pending hashtag text on confirmation and shows later remote changes", async () => {
    const user = userEvent.setup();
    let resolveSave!: () => void;
    const onSave = vi.fn(() => new Promise<void>((resolve) => { resolveSave = resolve; }));
    const client = new QueryClient();
    const view = (value: string) => (
      <QueryClientProvider client={client}>
        <TodoInlineContentEditor value={value} editable onSave={onSave} />
      </QueryClientProvider>
    );
    const { rerender } = baseRender(view("原正文"));
    await user.click(screen.getByRole("button", { name: "原正文" }));
    const textbox = screen.getByRole("textbox");
    textbox.textContent = "新正文 #work";
    fireEvent.input(textbox);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "新正文 #work" })).toBeInTheDocument();
    rerender(view("新正文"));
    await act(async () => { resolveSave(); });
    expect(screen.getByRole("button", { name: "新正文" })).toBeInTheDocument();
    rerender(view("远端更新"));
    expect(screen.getByRole("button", { name: "远端更新" })).toBeInTheDocument();
  });

  it("keeps the original text and due date after a rejected save for retry", async () => {
    const user = userEvent.setup();
    let rejectSave!: (error: Error) => void;
    const onSave = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSave = reject; }))
      .mockResolvedValueOnce(undefined);
    render(<TodoInlineContentEditor value="原正文" editable onSave={onSave} />);
    await user.click(screen.getByRole("button", { name: "原正文" }));
    const textbox = screen.getByRole("textbox");
    textbox.textContent = "提交完整方案 @20270315";
    fireEvent.input(textbox);
    await user.keyboard("{Enter}");
    await act(async () => { rejectSave(new Error("I/O failure")); });
    expect(screen.getByRole("textbox")).toHaveTextContent("提交完整方案 @20270315");
    await user.keyboard("{Enter}");
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[1]).toEqual(onSave.mock.calls[0]);
  });

  it("parses and displays an @ due date separately from the todo content", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    function ConfirmedEditor() {
      const [todo, setTodo] = useState<{ content: string; dueDate: string | null }>({ content: "提交方案", dueDate: null });
      return <TodoInlineContentEditor value={todo.content} dueDate={todo.dueDate} editable onSave={(content, dueDate) => {
        onSave(content, dueDate);
        setTodo({ content, dueDate: dueDate ?? null });
      }} />;
    }

    render(<ConfirmedEditor />);

    await user.click(screen.getByRole("button", { name: "提交方案" }));
    const textbox = screen.getByRole("textbox");
    await user.clear(textbox);
    await user.type(textbox, "提交最终方案@20270315");
    await user.keyboard("{Enter}");

    expect(onSave).toHaveBeenCalledWith("提交最终方案", "2027-03-15");
    const dueDate = screen.getByText("3月15日").closest("time");
    expect(dueDate).toHaveClass("todo-due-date");
    expect(dueDate).toHaveAttribute("datetime", "2027-03-15");
    expect(dueDate).toHaveAttribute("title", "截止日期：2027-03-15");
    expect(screen.queryByText("@20270315")).not.toBeInTheDocument();
  });

  it("returns to display mode immediately while a save is still pending", async () => {
    const user = userEvent.setup();
    let resolveSave: (() => void) | null = null;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        }),
    );

    render(
      <TodoInlineContentEditor
        value="和税务对齐相关方案"
        editable
        onSave={onSave}
      />,
    );

    await user.click(screen.getByRole("button", { name: "和税务对齐相关方案" }));

    const textbox = screen.getByRole("textbox");
    textbox.textContent = "同步法务最终意见";
    fireEvent.input(textbox);
    await user.keyboard("{Enter}");

    expect(onSave).toHaveBeenCalledWith("同步法务最终意见");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "同步法务最终意见" })).toBeInTheDocument();

    resolveSave?.();
  });

  it("uses a wrapping textarea and saves without manual line breaks", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();

    render(
      <TodoInlineContentEditor
        value="和税务对齐相关方案"
        editable
        onSave={onSave}
      />,
    );

    await user.click(screen.getByRole("button", { name: "和税务对齐相关方案" }));

    const textbox = screen.getByRole("textbox");
    expect(textbox).toHaveAttribute("contenteditable", "true");

    textbox.textContent = "第一段 第二段";
    fireEvent.input(textbox);
    expect(screen.getByRole("textbox")).toHaveTextContent("第一段 第二段");

    await user.keyboard("{Enter}");

    expect(onSave).toHaveBeenCalledWith("第一段 第二段");
  });

  it("inserts internal reference tokens while editing and renders clickable chips in display mode", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onOpenInternalReference = vi.fn(async () => true);
    const searchSpy = vi
      .spyOn(projectMindApi, "internalReferenceSearch")
      .mockResolvedValue([
        {
          kind: "todo",
          id: 18,
          label: "推进预算审批",
          projectId: 1,
          subtitle: "Alpha · Kickoff",
          updatedAt: "2026-04-06T10:00:00.000Z",
        },
      ]);

    const { container, rerender } = render(
      <TodoInlineContentEditor
        value="处理事项"
        editable
        onSave={onSave}
        internalReferenceContext={{ scope: "project", projectId: 1 }}
        onOpenInternalReference={onOpenInternalReference}
      />,
    );

    await user.click(screen.getByRole("button", { name: "处理事项" }));
    const textbox = screen.getByRole("textbox");
    textbox.textContent = "";
    fireEvent.input(textbox);
    await user.keyboard("[[[[");
    expect(await screen.findByRole("option", { name: /Todo.*推进预算审批/u })).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox")).toHaveTextContent("Todo推进预算审批");
    expect(container.querySelector(".internal-reference-chip--todo")).toBeTruthy();
    await user.type(screen.getByRole("textbox"), "很重要");

    await user.keyboard("{Enter}");
    expect(onSave).toHaveBeenCalledWith("[[todo:18|推进预算审批]] 很重要");

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <TodoInlineContentEditor
          value="处理 [[todo:18|推进预算审批]] 很重要"
          editable
          onSave={onSave}
          internalReferenceContext={{ scope: "project", projectId: 1 }}
          onOpenInternalReference={onOpenInternalReference}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("link", { name: /Todo.*推进预算审批/u }));

    expect(onOpenInternalReference).toHaveBeenCalledWith({
      refKind: "todo",
      refId: 18,
      label: "推进预算审批",
    });
    searchSpy.mockRestore();
  });

  it("supports contact mention insertion while editing", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const searchSpy = vi.spyOn(projectMindApi, "contactSearch").mockResolvedValue([
      {
        id: 7,
        name: "张三",
        nicknames: "",
        notes: "",
        revision: 1,
        pinyinFull: "zhang san",
        pinyinAbbr: "zs",
        email: "",
        employeeId: "",
        role: "",
        department: "",
        createdAt: "2026-04-06T10:00:00.000Z",
        updatedAt: "2026-04-06T10:00:00.000Z",
      },
    ]);

    render(
      <TodoInlineContentEditor
        value="联系"
        editable
        onSave={onSave}
      />,
    );

    await user.click(screen.getByRole("button", { name: "联系" }));
    await user.type(screen.getByRole("textbox"), " @zh");
    expect(await screen.findByRole("option", { name: /张三/u })).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox")).toHaveTextContent("联系 张三");
    expect(screen.getByRole("textbox")).not.toHaveTextContent("contact:");
    expect(screen.getByRole("textbox").querySelector('[data-contact-id="7"]')).not.toBeNull();
    await user.keyboard("{Enter}");

    expect(onSave).toHaveBeenCalledWith("联系 @[contact:7|张三]");
    searchSpy.mockRestore();
  });
});
