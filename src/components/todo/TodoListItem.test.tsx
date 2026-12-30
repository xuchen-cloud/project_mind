import { waitFor, act, fireEvent, render as baseRender, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import type { TodoRecord } from "../../lib/types";
import { useLayoutMode } from "../../state/layout-mode";
import { TodoListItem } from "./TodoListItem";

function render(ui: ReactElement) {
  return baseRender(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>,
  );
}

const todo: TodoRecord = {
  revision: 1,
  id: 7,
  scope: "project",
  projectId: 9,
  content: "Review the contract draft",
  status: "unfinished",
  priority: "not_urgent_important",
  createdAt: "2026-04-06T08:00:00.000Z",
  updatedAt: "2026-04-06T10:00:00.000Z",
  progresses: [],
};

describe("TodoListItem", () => {
  function renderItem(partialTodo: Partial<TodoRecord> = {}, extraProps: Record<string, unknown> = {}) {
    return render(
      <TodoListItem
        todo={{ ...todo, ...partialTodo }}
        onToggleStatus={vi.fn()}
        onUpdatePriority={vi.fn()}
        onUpdateContent={vi.fn()}
        onAddProgress={vi.fn()}
        onUpdateProgress={vi.fn()}
        onDeleteProgress={vi.fn()}
        onToggleExpanded={vi.fn()}
        onOpenContextMenu={vi.fn()}
        {...extraProps}
      />,
    );
  }

  afterEach(() => useLayoutMode.setState({ mode: "classic" }));

  it("completes a modern task through the shared checkbox", async () => {
    useLayoutMode.setState({ mode: "modern" });
    const user = userEvent.setup();
    const onToggleStatus = vi.fn();
    renderItem({}, { onToggleStatus });
    const checkbox = screen.getByRole("checkbox", { name: "标记为已完成" });
    expect(checkbox).toHaveClass("todo-card__checkbox");
    await user.click(checkbox);
    expect(onToggleStatus.mock.calls).toEqual([[7, "finished"]]);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("keeps expanded priority next to the due date and opens priority editing without starting title editing", async () => {
    useLayoutMode.setState({ mode: "modern" });
    const user = userEvent.setup();
    renderItem({ dueDate: "2026-12-30" }, { expanded: true, allowInlineEdit: true });
    const priority = screen.getByRole("button", { name: "编辑优先级，P3 · 不紧急但重要" });
    expect(priority.closest(".todo-task-meta")?.querySelector(".todo-due-date")).toBeInTheDocument();
    await user.click(priority);
    expect(screen.getByRole("button", { name: "P3 · 不紧急但重要" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("does not render the old priority dot button", () => {
    renderItem();

    expect(
      screen.queryByRole("button", { name: "修改优先级：P3 · 不紧急但重要" }),
    ).not.toBeInTheDocument();
  });

  it("stores the priority color on the todo card so the left rail can render it", () => {
    renderItem({ priority: "urgent_important" });

    expect(document.getElementById("todo-7")).toHaveStyle({
      "--todo-priority-color": "var(--color-todo-p1)",
    });
  });

  it("scopes the priority accent to the primary todo area", () => {
    renderItem({
      tags: [{ id: 12, label: "法务", colorKey: "red" }],
      progresses: [
        {
          id: 31,
          todoId: todo.id,
          todoRevision: 1,
          content: "等待财务确认",
          progressDate: "2026-04-05",
          createdAt: "2026-04-05T09:00:00.000Z",
          status: "unfinished",
          completedAt: null,
          orderIndex: 0,
        },
      ],
    });

    const primary = document.querySelector("#todo-7 .todo-card__primary");
    const subtasks = document.querySelector("#todo-7 .todo-card__subtasks");

    expect(primary).toBeInTheDocument();
    expect(subtasks).toBeInTheDocument();
    expect(primary).toHaveTextContent("Review the contract draft");
    expect(primary).not.toHaveTextContent("法务");
    expect(document.querySelector(".todo-card__tag-row")).toHaveTextContent("法务");
    expect(primary).not.toHaveTextContent("等待财务确认");
    expect(subtasks).toHaveTextContent("等待财务确认");
  });

  it("keeps the main completion button on the headline row", async () => {
    const user = userEvent.setup();
    const onToggleStatus = vi.fn(async () => undefined);

    renderItem({}, { onToggleStatus });
    await user.click(screen.getByRole("button", { name: "标记为已完成" }));

    expect(onToggleStatus).toHaveBeenCalledWith(7, "finished");
  });

  it("opens a context menu on right click", () => {
    const onOpenContextMenu = vi.fn();

    renderItem({}, { onOpenContextMenu });

    fireEvent.contextMenu(document.getElementById("todo-7") as HTMLElement, {
      clientX: 120,
      clientY: 48,
    });

    expect(onOpenContextMenu).toHaveBeenCalledWith(7, 120, 48);
  });

  it("opens the task menu from a focused non-input control with keyboard shortcuts", () => {
    const onOpenContextMenu = vi.fn();
    renderItem({}, { onOpenContextMenu });
    const control = screen.getByRole("button", { name: "标记为已完成" });
    vi.spyOn(control, "getBoundingClientRect").mockReturnValue({ left: 24, bottom: 60 } as DOMRect);
    fireEvent.keyDown(control, { key: "F10", shiftKey: true });
    fireEvent.keyDown(control, { key: "ContextMenu" });
    expect(onOpenContextMenu.mock.calls).toEqual([[7, 24, 60], [7, 24, 60]]);
  });

  it("keeps subitem context menus local and restores their focused opener on Escape", () => {
    const onOpenContextMenu = vi.fn();
    renderItem({ progresses: [{ id: 31, todoId: 7, todoRevision: 1, content: "子项", progressDate: "2026-04-05", createdAt: "2026-04-05", status: "unfinished", completedAt: null, orderIndex: 0 }] }, { onOpenContextMenu });
    const control = screen.getByRole("button", { name: "标记子项完成" });
    control.focus();
    fireEvent.keyDown(control, { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu", { name: "Todo 子项操作" });
    expect(onOpenContextMenu).not.toHaveBeenCalled();
    fireEvent.contextMenu(menu);
    expect(onOpenContextMenu).not.toHaveBeenCalled();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(control).toHaveFocus();
    fireEvent.contextMenu(control, { clientX: 30, clientY: 40 });
    expect(screen.getByRole("menu", { name: "Todo 子项操作" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("menu", { name: "Todo 子项操作" }), { key: "Escape" });
    fireEvent.keyDown(control, { key: "ContextMenu" });
    expect(screen.getByRole("menu", { name: "Todo 子项操作" })).toBeInTheDocument();
    expect(onOpenContextMenu).not.toHaveBeenCalled();
  });

  it("preserves native editing context-menu keys", async () => {
    const onOpenContextMenu = vi.fn();
    renderItem({}, { onOpenContextMenu, allowInlineEdit: true });
    fireEvent.click(screen.getByRole("button", { name: todo.content }));
    const editor = screen.getByRole("textbox");
    fireEvent.keyDown(editor, { key: "F10", shiftKey: true });
    fireEvent.contextMenu(editor);
    expect(onOpenContextMenu).not.toHaveBeenCalled();
  });

  it("does not render an empty tag editor by default", () => {
    renderItem();

    expect(screen.queryByPlaceholderText("# 新增标签")).not.toBeInTheDocument();
  });

  it("shows tags as read-only in display mode", () => {
    renderItem({
      tags: [{ id: 12, label: "法务", colorKey: "red" }],
    });

    expect(screen.getByText("法务")).toBeInTheDocument();
    expect(screen.queryByLabelText("移除标签 法务")).not.toBeInTheDocument();
  });

  it("round-trips original URL text through inline editing and restores the link", async () => {
    const user = userEvent.setup();
    const content = "Review https://example.com/a?x=1。";

    renderItem({ content }, { allowInlineEdit: true });
    expect(screen.getByRole("link", { name: "https://example.com/a?x=1" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: content }));

    const editor = screen.getByRole("textbox");
    expect(editor.parentElement).toHaveClass("todo-editor-field");
    expect(editor).toHaveTextContent(content);
    await user.type(editor, "{Enter}");

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "https://example.com/a?x=1" })).toBeInTheDocument();
  });

  it("shows removable tags while inline content is editing", async () => {
    const user = userEvent.setup();
    renderItem(
      {
        tags: [{ id: 12, label: "法务", colorKey: "red" }],
      },
      { allowInlineEdit: true, onUpdateTags: vi.fn(), availableTags: [] },
    );

    await user.click(screen.getByRole("button", { name: "Review the contract draft" }));
    expect(screen.getByLabelText("移除标签 法务")).toBeInTheDocument();
  });

  it("keeps priority editing available after text blur without a project selector", async () => {
    const user = userEvent.setup();
    const onUpdatePriority = vi.fn();
    const onToggleStatus = vi.fn();
    renderItem({}, { allowInlineEdit: true, onUpdatePriority, onToggleStatus });
    await user.click(screen.getByRole("button", { name: "Review the contract draft" }));
    expect(screen.queryByRole("combobox", { name: "Todo 归属" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "P1 · 紧急且重要" }));
    expect(onUpdatePriority).toHaveBeenCalledWith(7, "urgent_important");
    expect(screen.getByRole("button", { name: "收起" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(screen.queryByRole("button", { name: "P1 · 紧急且重要" })).not.toBeInTheDocument();
    expect(onToggleStatus).not.toHaveBeenCalled();
  });

  it.each(["pointer", "keyboard"])("closes editing once after a %s save without completing the task", async (mode) => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    const status = vi.fn();
    renderItem({ content: "培训 @[contact:17|林岚]" }, { allowInlineEdit: true, onUpdateContent: save, onToggleStatus: status });
    await user.click(screen.getByRole("button", { name: /培训/ }));
    const editor = screen.getByRole("textbox");
    editor.firstChild!.textContent = "核对：培训 ";
    fireEvent.input(editor);
    const close = screen.getByRole("button", { name: "收起" });
    if (mode === "keyboard") {
      act(() => close.focus());
      await user.keyboard("{Enter}");
    } else {
      await user.pointer({ target: close, keys: "[MouseLeft>]" });
      expect(editor).toHaveFocus();
      await user.pointer({ target: close, keys: "[/MouseLeft]" });
    }
    await waitFor(() => expect(screen.queryByRole("button", { name: "收起" })).toBeNull());
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(7, "核对：培训 @[contact:17|林岚]", undefined);
    expect(status).not.toHaveBeenCalled();
  });

  it("keeps the exact draft editable after collapsing fails and retries once", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
    renderItem({ content: "培训 @[contact:17|林岚]" }, { allowInlineEdit: true, onUpdateContent: save });
    await user.click(screen.getByRole("button", { name: /培训/ }));
    const editor = screen.getByRole("textbox");
    editor.firstChild!.textContent = "核对：培训 ";
    fireEvent.input(editor);
    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(await screen.findByRole("textbox")).toHaveTextContent("核对：培训 林岚");
    expect(screen.getByRole("button", { name: "收起" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "收起" })).toBeNull());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  });

  it("adds an explicit Workspace Tag while editing an untagged Workspace Todo", async () => {
    const user = userEvent.setup();
    const onUpdateTags = vi.fn(async () => undefined);
    const workspaceTag = {
      id: 22,
      label: "复盘",
      colorKey: "teal" as const,
      usageCount: 0,
      createdAt: "2026-07-30T08:00:00.000Z",
      updatedAt: "2026-07-30T08:00:00.000Z",
    };

    renderItem(
      {
        scope: "workspace",
        projectId: null,
        tags: [],
      },
      {
        allowInlineEdit: true,
        onUpdateTags,
        availableTags: [workspaceTag],
      },
    );

    await user.click(screen.getByRole("button", { name: "Review the contract draft" }));
    const tagInput = screen.getByRole("combobox", { name: "新增标签" });
    expect(tagInput.closest("label")?.querySelector("svg")).toBeNull();
    await user.type(tagInput, "复盘{Enter}");

    expect(onUpdateTags).toHaveBeenCalledWith({
      todoId: 7,
      tagIds: [22],
      optimisticTags: [expect.objectContaining({ id: 22, label: "复盘" })],
    });
  });

  it("does not offer Workspace Tags while editing a Project Todo in the Workspace Rail", async () => {
    const user = userEvent.setup();

    renderItem(
      { tags: [] },
      {
        allowInlineEdit: true,
        allowTagCreation: false,
        onUpdateTags: vi.fn(),
        availableTags: [
          {
            id: 22,
            label: "复盘",
            colorKey: "teal",
            usageCount: 0,
            createdAt: "2026-07-30T08:00:00.000Z",
            updatedAt: "2026-07-30T08:00:00.000Z",
          },
        ],
      },
    );

    await user.click(screen.getByRole("button", { name: "Review the contract draft" }));

    expect(screen.queryByPlaceholderText("# 新增标签")).not.toBeInTheDocument();
  });

  it("marks an unfinished sub item as finished", async () => {
    const user = userEvent.setup();
    const onUpdateProgress = vi.fn(async () => undefined);

    renderItem(
      {
        progresses: [
          {
            id: 31,
            todoId: todo.id,
            todoRevision: 1,
            content: "等待财务确认",
            progressDate: "2026-04-05",
            createdAt: "2026-04-05T09:00:00.000Z",
            status: "unfinished",
            completedAt: null,
            orderIndex: 0,
          },
        ],
      },
      { onUpdateProgress },
    );

    expect(screen.getByText("等待财务确认")).toBeInTheDocument();
    expect(
      screen
        .getByRole("button", { name: "标记子项完成" })
        .compareDocumentPosition(screen.getByText("等待财务确认")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "标记子项完成" }));

    await waitFor(() => expect(onUpdateProgress).toHaveBeenCalledWith(31, {
      content: "等待财务确认",
      progressDate: "2026-04-05",
      status: "finished",
    }));
    expect(screen.getByText("等待财务确认").closest(".todo-progress-item")?.className).toContain(
      "todo-progress-item--completing",
    );
  });

  it("allows a Subtask completion to be immediately undone while persistence is pending", async () => {
    const user = userEvent.setup();
    const onUpdateProgress = vi.fn(() => new Promise<void>(() => undefined));

    renderItem(
      {
        progresses: [
          {
            id: 31,
            todoId: todo.id,
            todoRevision: 1,
            content: "等待财务确认",
            progressDate: "2026-04-05",
            createdAt: "2026-04-05T09:00:00.000Z",
            status: "unfinished",
            completedAt: null,
            orderIndex: 0,
          },
        ],
      },
      { onUpdateProgress },
    );

    await user.click(screen.getByRole("button", { name: "标记子项完成" }));
    await waitFor(() => expect(onUpdateProgress).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "标记子项未完成" }));

    expect(onUpdateProgress).toHaveBeenNthCalledWith(1, 31, {
      content: "等待财务确认",
      progressDate: "2026-04-05",
      status: "finished",
    });
    expect(onUpdateProgress).toHaveBeenNthCalledWith(2, 31, {
      content: "等待财务确认",
      progressDate: "2026-04-05",
      status: "unfinished",
    });
  });

  it("allows clicking an unfinished subitem body to edit it", async () => {
    const user = userEvent.setup();

    renderItem(
      {
        progresses: [
          {
            id: 31,
            todoId: todo.id,
            todoRevision: 1,
            content: "等待财务确认",
            progressDate: "2026-04-05",
            createdAt: "2026-04-05T09:00:00.000Z",
            status: "unfinished",
            completedAt: null,
            orderIndex: 0,
          },
        ],
      },
      { allowInlineProgress: true },
    );

    await user.click(screen.getByRole("button", { name: "等待财务确认" }));

    expect(screen.getByRole("textbox")).toBeInTheDocument();
  });

  it("returns a subitem to display mode immediately while its edit save is pending", async () => {
    const user = userEvent.setup();
    let resolveSave: (() => void) | null = null;
    const onUpdateProgress = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        }),
    );

    renderItem(
      {
        progresses: [
          {
            id: 31,
            todoId: todo.id,
            todoRevision: 1,
            content: "等待财务确认",
            progressDate: "2026-04-05",
            createdAt: "2026-04-05T09:00:00.000Z",
            status: "unfinished",
            completedAt: null,
            orderIndex: 0,
          },
        ],
      },
      { allowInlineProgress: true, onUpdateProgress },
    );

    await user.click(screen.getByRole("button", { name: "等待财务确认" }));
    const textbox = screen.getByRole("textbox");
    await user.clear(textbox);
    await user.type(textbox, "等待财务最终盖章");
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "等待财务最终盖章" })).toBeInTheDocument();

    await act(async () => { resolveSave?.(); });
    const nextSubtask = await screen.findByRole("textbox");
    expect(nextSubtask).toHaveFocus();
    expect(nextSubtask).toHaveTextContent("");
  });

  it("applies a visual transition state while a sub item is completing", () => {
    renderItem(
      {
        progresses: [
          {
            id: 31,
            todoId: todo.id,
            todoRevision: 1,
            content: "等待财务确认",
            progressDate: "2026-04-05",
            createdAt: "2026-04-05T09:00:00.000Z",
            status: "finished",
            completedAt: "2026-04-05T09:10:00.000Z",
            orderIndex: 0,
          },
        ],
      },
      {
        expanded: true,
        onToggleExpanded: vi.fn(),
      },
    );

    expect(screen.getByText("等待财务确认").closest("article")?.className).toContain(
      "todo-progress-item",
    );
  });

  it("renders only the @ due date, not the sub item creation date", () => {
    renderItem({
      progresses: [
        {
          id: 31,
          todoId: todo.id,
          todoRevision: 1,
          content: "等待财务确认",
          progressDate: "2026-04-05",
          dueDate: "2027-03-15",
          createdAt: "2026-04-05T09:00:00.000Z",
          status: "unfinished",
          completedAt: null,
          orderIndex: 0,
        },
      ],
    });

    const dueDate = screen.getByText("3月15日").closest("time");
    expect(dueDate).toHaveClass("todo-due-date");
    expect(dueDate).toHaveAttribute("datetime", "2027-03-15");
    expect(screen.queryByText("4月5日")).not.toBeInTheDocument();
  });

  it("renders the expand control alongside the add-subitem row", () => {
    renderItem(
      {
        progresses: [
          {
            id: 31,
            todoId: todo.id,
            todoRevision: 1,
            content: "已完成确认",
            progressDate: "2026-04-05",
            createdAt: "2026-04-05T09:00:00.000Z",
            status: "finished",
            completedAt: "2026-04-05T09:10:00.000Z",
            orderIndex: 0,
          },
        ],
      },
      { allowInlineProgress: true },
    );

    const expandButton = screen.getByRole("button", { name: "展开已完成子项" });
    const subitemRow = expandButton.closest(".todo-card__subitem-row");

    expect(subitemRow).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加子任务" })).toBeInTheDocument();
  });

  it("does not render the expand control when there are no completed subitems", () => {
    renderItem({}, { allowInlineProgress: true });

    expect(screen.queryByRole("button", { name: "展开已完成子项" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添加子任务" })).toBeInTheDocument();
  });

  it("reveals Subtask controls only after dwelling in the bottom hover zone", () => {
    vi.useFakeTimers();

    try {
      renderItem({}, { allowInlineProgress: true });

      const card = document.getElementById("todo-7") as HTMLElement;
      const subitemRow = card.querySelector(".todo-card__subitem-row") as HTMLElement;
      vi.spyOn(card, "getBoundingClientRect").mockReturnValue({
        bottom: 100,
        height: 100,
        left: 0,
        right: 300,
        top: 0,
        width: 300,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const movePointerTo = (clientY: number) => {
        const event = new Event("pointermove", { bubbles: true });
        Object.defineProperty(event, "clientY", { value: clientY });
        fireEvent(card, event);
      };

      expect(subitemRow).not.toHaveClass("todo-card__subitem-row--visible");

      movePointerTo(85);
      act(() => vi.advanceTimersByTime(500));
      expect(subitemRow).not.toHaveClass("todo-card__subitem-row--visible");

      movePointerTo(90);
      act(() => vi.advanceTimersByTime(399));
      expect(subitemRow).not.toHaveClass("todo-card__subitem-row--visible");

      act(() => vi.advanceTimersByTime(1));
      expect(subitemRow).toHaveClass("todo-card__subitem-row--visible");

      fireEvent.pointerLeave(subitemRow);
      expect(subitemRow).not.toHaveClass("todo-card__subitem-row--visible");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the completion control in place but disables it while editing Todo content", async () => {
    const user = userEvent.setup();

    renderItem({}, { allowInlineEdit: true });

    await user.click(screen.getByRole("button", { name: "Review the contract draft" }));

    expect(screen.getByRole("textbox").parentElement).toHaveClass("todo-editor-field");
    expect(screen.getByRole("button", { name: "标记为已完成" })).toBeDisabled();
    expect(document.getElementById("todo-7")?.getAttribute("data-state")).toContain("editing");
  });

  it("reveals Subtask and expand controls immediately while the Todo card is editing", async () => {
    const user = userEvent.setup();

    renderItem(
      {
        progresses: [
          {
            id: 31,
            todoId: todo.id,
            todoRevision: 1,
            content: "已完成确认",
            progressDate: "2026-04-05",
            createdAt: "2026-04-05T09:00:00.000Z",
            status: "finished",
            completedAt: "2026-04-05T09:10:00.000Z",
            orderIndex: 0,
          },
        ],
      },
      { allowInlineEdit: true, allowInlineProgress: true },
    );

    const row = document.querySelector("#todo-7 .todo-card__subitem-row");
    expect(row).not.toHaveClass("todo-card__subitem-row--visible");

    await user.click(screen.getByRole("button", { name: "Review the contract draft" }));

    expect(document.querySelector("#todo-7 .todo-card__subitem-row")).toHaveClass("todo-card__subitem-row--visible");
    expect(screen.getByRole("button", { name: "添加子任务" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开已完成子项" })).toBeInTheDocument();
  });

  it("hides the completed-Subtask control while editing", async () => {
    const user = userEvent.setup();

    renderItem(
      {
        progresses: [
          {
            id: 31,
            todoId: todo.id,
            todoRevision: 1,
            content: "已完成确认",
            progressDate: "2026-04-05",
            createdAt: "2026-04-05T09:00:00.000Z",
            status: "finished",
            completedAt: "2026-04-05T09:10:00.000Z",
            orderIndex: 0,
          },
        ],
      },
      { allowInlineProgress: true },
    );

    await user.click(screen.getByRole("button", { name: "添加子任务" }));

    const hiddenExpandButton = document.querySelector(
      ".todo-card__expand--hidden",
    ) as HTMLButtonElement;
    expect(hiddenExpandButton).toHaveClass("todo-card__expand--hidden");
    expect(hiddenExpandButton).toBeDisabled();
    expect(hiddenExpandButton).toHaveAttribute("tabindex", "-1");
    expect(document.getElementById("todo-7")?.getAttribute("data-state")).toContain(
      "progress-editing",
    );
  });
});
