import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Bold, Copy, Trash2 } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ActionContextMenu } from "./ActionContextMenu";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ActionContextMenu", () => {
  it("keeps the entry origin at the clamped pointer position", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 240 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 160 });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(42);

    render(
      <ActionContextMenu
        x={230}
        y={150}
        ariaLabel="测试菜单"
        onClose={vi.fn()}
        actions={[{ label: "复制", onSelect: vi.fn() }]}
      />,
    );

    const panel = screen.getByRole("menu", { name: "测试菜单" }).parentElement;
    expect(panel).toHaveStyle({ left: "52px", top: "106px", transformOrigin: "176px 42px" });
  });

  it("clamps a top-left pointer origin to the visible panel corner", () => {
    render(
      <ActionContextMenu
        x={2}
        y={3}
        ariaLabel="左上菜单"
        onClose={vi.fn()}
        actions={[{ label: "复制", onSelect: vi.fn() }]}
      />,
    );

    const panel = screen.getByRole("menu", { name: "左上菜单" }).parentElement;
    expect(panel).toHaveStyle({ left: "12px", top: "12px", transformOrigin: "0px 0px" });
  });

  it("uses the pointer as the origin when no viewport clamp is needed", () => {
    render(
      <ActionContextMenu
        x={48}
        y={56}
        ariaLabel="普通菜单"
        onClose={vi.fn()}
        actions={[{ label: "复制", onSelect: vi.fn() }]}
      />,
    );
    const panel = screen.getByRole("menu", { name: "普通菜单" }).parentElement;
    expect(panel).toHaveStyle({ left: "48px", top: "56px", transformOrigin: "0px 0px" });
  });

  it("renders separators, focuses the menu container, and supports keyboard navigation", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCopy = vi.fn();
    const onDelete = vi.fn();

    render(
      <ActionContextMenu
        x={24}
        y={32}
        ariaLabel="测试菜单"
        onClose={onClose}
        actions={[
          {
            key: "copy",
            label: "复制",
            icon: Copy,
            shortcut: "Mod+C",
            onSelect: onCopy,
          },
          {
            key: "disabled",
            label: "不可用项",
            disabled: true,
            onSelect: vi.fn(),
          },
          { type: "separator", key: "separator-1" },
          {
            key: "delete",
            label: "删除",
            icon: Trash2,
            tone: "danger",
            onSelect: onDelete,
          },
        ]}
      />,
    );

    const menu = screen.getByRole("menu", { name: "测试菜单" });
    const copyItem = screen.getByRole("menuitem", { name: /复制/i });
    const deleteItem = screen.getByRole("menuitem", { name: /删除/i });

    expect(menu).toHaveFocus();
    expect(copyItem.className).toContain("context-menu__item");
    expect(screen.getByRole("separator")).toBeInTheDocument();
    expect(deleteItem.className).toContain("text-danger");

    await user.keyboard("{ArrowDown}");
    expect(copyItem).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(deleteItem).toHaveFocus();

    await user.keyboard("{ArrowUp}");
    expect(copyItem).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("closes on escape and outside click", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <div>
        <button type="button">outside</button>
        <ActionContextMenu
          x={24}
          y={32}
          ariaLabel="测试菜单"
          onClose={onClose}
          actions={[
            {
              key: "copy",
              label: "复制",
              icon: Copy,
              onSelect: vi.fn(),
            },
          ]}
        />
      </div>,
    );

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "outside" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("closes on scroll, resize, and window blur", () => {
    const onClose = vi.fn();

    render(
      <ActionContextMenu
        x={24}
        y={32}
        ariaLabel="测试菜单"
        onClose={onClose}
        actions={[
          {
            key: "copy",
            label: "复制",
            icon: Copy,
            onSelect: vi.fn(),
          },
        ]}
      />,
    );

    fireEvent.scroll(window);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.resize(window);
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.blur(window);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("opens a submenu and runs nested actions", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onNestedSelect = vi.fn();

    render(
      <ActionContextMenu
        x={24}
        y={32}
        ariaLabel="测试菜单"
        onClose={onClose}
        actions={[
          {
            type: "submenu",
            key: "format",
            label: "格式",
            actions: [
              {
                key: "bold",
                label: "加粗",
                icon: Copy,
                onSelect: onNestedSelect,
              },
            ],
          },
        ]}
      />,
    );

    await user.hover(screen.getByRole("menuitem", { name: "格式" }));
    await user.click(await screen.findByRole("menuitem", { name: "加粗" }));

    expect(onNestedSelect).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders featured rows, selected state, and inline action groups", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onBold = vi.fn();

    render(
      <ActionContextMenu
        x={24}
        y={32}
        ariaLabel="测试菜单"
        onClose={onClose}
        actions={[
          {
            type: "submenu",
            key: "block",
            label: "正文",
            icon: Copy,
            featured: true,
            selected: true,
            actions: [
              {
                key: "paragraph",
                label: "正文",
                icon: Copy,
                selected: true,
                onSelect: vi.fn(),
              },
            ],
          },
          { type: "separator", key: "separator-1" },
          {
            type: "inline-actions",
            key: "inline-format",
            ariaLabel: "文本格式",
            actions: [
              {
                key: "bold",
                label: "加粗",
                icon: Bold,
                active: true,
                onSelect: onBold,
              },
            ],
          },
        ]}
      />,
    );

    const featuredItem = screen.getByRole("menuitem", { name: "正文" });
    expect(featuredItem.closest(".context-menu__panel")).toHaveStyle({ width: "176px" });
    expect(featuredItem.dataset.featured).toBe("true");
    expect(featuredItem.dataset.selected).toBe("true");
    expect(screen.getByRole("group", { name: "文本格式" })).toBeInTheDocument();

    const boldButton = screen.getByRole("button", { name: "加粗" });
    expect(boldButton.className).toContain("context-menu__inline-action");
    expect(boldButton.className).toContain("aspect-square");
    expect(boldButton.className).toContain("w-full");
    expect(boldButton.querySelector("svg")).toHaveAttribute("width", "14");
    expect(boldButton.querySelector("svg")).toHaveAttribute("height", "14");

    await user.click(boldButton);
    expect(onBold).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows scroll selection and pane shortcut without changing the title's accessible name", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn(), onClose = vi.fn();
    const title = "完整的长标签标题不会因为所在栏提示而改变";
    render(<ActionContextMenu x={24} y={32} onClose={onClose} actions={[{
      type: "scroll-actions", actions: [
        { label: title, selected: true, shortcut: "左栏", onSelect },
        { label: "禁用", disabled: true, onSelect: vi.fn() },
        { label: "右侧内容", shortcut: "右栏", onSelect },
      ],
    }]} />);
    const first = screen.getByRole("menuitem", { name: title });
    expect(first).toHaveAttribute("title", title);
    expect(first).toHaveAttribute("data-selected", "true");
    expect(first.querySelector(".lucide-check")).toBeInTheDocument();
    expect(screen.getByText("左栏")).toBeInTheDocument();
    await user.keyboard("{ArrowDown}");
    expect(first).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "右侧内容" })).toHaveFocus();
    await user.keyboard("{ArrowUp}{Enter}");
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes a focused scroll menu with Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ActionContextMenu x={24} y={32} onClose={onClose} actions={[{
      type: "scroll-actions", actions: [{ label: "内容", onSelect: vi.fn() }],
    }]} />);
    await user.keyboard("{ArrowDown}{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("renders scroll action groups with constrained height", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSelect = vi.fn();

    render(
      <ActionContextMenu
        x={24}
        y={32}
        ariaLabel="测试菜单"
        onClose={onClose}
        actions={[
          {
            type: "scroll-actions",
            key: "skills",
            ariaLabel: "快捷操作列表",
            maxVisibleItems: 3,
            actions: Array.from({ length: 6 }, (_, index) => ({
              key: `skill-${index}`,
              label: `技能 ${index + 1}`,
              onSelect,
            })),
          },
        ]}
      />,
    );

    const group = screen.getByRole("group", { name: "快捷操作列表" });
    expect(group).toHaveStyle({ maxHeight: "102px" });
    expect(screen.getByRole("menuitem", { name: "技能 6" })).toBeInTheDocument();

    await user.click(screen.getByRole("menuitem", { name: "技能 6" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays open when a scroll action group is scrolled", () => {
    const onClose = vi.fn();

    render(
      <ActionContextMenu
        x={24}
        y={32}
        ariaLabel="测试菜单"
        onClose={onClose}
        actions={[
          {
            type: "scroll-actions",
            key: "skills",
            ariaLabel: "快捷操作列表",
            maxVisibleItems: 3,
            actions: Array.from({ length: 6 }, (_, index) => ({
              key: `skill-${index}`,
              label: `技能 ${index + 1}`,
              onSelect: vi.fn(),
            })),
          },
        ]}
      />,
    );

    fireEvent.scroll(screen.getByRole("group", { name: "快捷操作列表" }));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not steal focus when autoFocus is disabled", () => {
    render(
      <ActionContextMenu
        x={24}
        y={32}
        ariaLabel="测试菜单"
        autoFocus={false}
        onClose={vi.fn()}
        actions={[
          {
            key: "copy",
            label: "复制",
            icon: Copy,
            onSelect: vi.fn(),
          },
        ]}
      />,
    );

    expect(screen.getByRole("menu", { name: "测试菜单" })).not.toHaveFocus();
  });

  it("opens submenus to the left near the right viewport edge", async () => {
    const user = userEvent.setup();

    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 700,
    });

    render(
      <ActionContextMenu
        x={650}
        y={32}
        ariaLabel="测试菜单"
        onClose={vi.fn()}
        actions={[
          {
            type: "submenu",
            key: "format",
            label: "格式",
            actions: [
              {
                key: "bold",
                label: "加粗",
                icon: Bold,
                onSelect: vi.fn(),
              },
            ],
          },
        ]}
      />,
    );

    const menu = screen.getByRole("menu", { name: "测试菜单" });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(176);
    const formatItem = screen.getByRole("menuitem", { name: "格式" });
    vi.spyOn(menu, "getBoundingClientRect").mockReturnValue(rect({ left: 392, top: 32, right: 688, bottom: 80 }));
    vi.spyOn(formatItem, "getBoundingClientRect").mockReturnValue(rect({ left: 404, top: 40, right: 688, bottom: 78 }));

    await user.hover(formatItem);

    const submenu = await screen.findByRole("menu", { name: "格式 子菜单" });
    const submenuWrapper = submenu.closest(".context-menu__submenu-panel")?.parentElement as HTMLElement;
    expect(submenuWrapper.style.right).toBe("calc(100% + 5px)");
    expect(submenuWrapper.style.left).toBe("");
  });

  it("shifts submenus upward near the bottom viewport edge", async () => {
    const user = userEvent.setup();

    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 260,
    });

    render(
      <ActionContextMenu
        x={24}
        y={180}
        ariaLabel="测试菜单"
        onClose={vi.fn()}
        actions={[
          {
            type: "submenu",
            key: "style",
            label: "样式",
            actions: Array.from({ length: 8 }, (_, index) => ({
              key: `style-${index}`,
              label: `样式 ${index + 1}`,
              onSelect: vi.fn(),
            })),
          },
        ]}
      />,
    );

    const menu = screen.getByRole("menu", { name: "测试菜单" });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(236);
    const styleItem = screen.getByRole("menuitem", { name: "样式" });
    Object.defineProperty(styleItem, "offsetTop", {
      configurable: true,
      value: 120,
    });
    vi.spyOn(menu, "getBoundingClientRect").mockReturnValue(rect({ left: 24, top: 180, right: 320, bottom: 230 }));
    vi.spyOn(styleItem, "getBoundingClientRect").mockReturnValue(rect({ left: 32, top: 196, right: 300, bottom: 234 }));

    await user.hover(styleItem);

    const submenu = await screen.findByRole("menu", { name: "样式 子菜单" });
    const submenuWrapper = submenu.closest(".context-menu__submenu-panel")?.parentElement as HTMLElement;
    expect(Number.parseFloat(submenuWrapper.style.top)).toBeLessThan(112);
  });
});

function rect({
  left,
  top,
  right,
  bottom,
}: {
  left: number;
  top: number;
  right: number;
  bottom: number;
}) {
  return {
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    toJSON: () => {},
  } as DOMRect;
}

it("returns keyboard focus to the invoking row on Escape", async () => {
  const user = userEvent.setup();
  const view = render(<button>记录</button>);
  const row = screen.getByRole("button", { name: "记录" });
  row.focus();
  const close = vi.fn();
  view.rerender(<><button>记录</button><ActionContextMenu x={20} y={30} onClose={close}
    actions={[{ label: "重命名", onSelect: vi.fn() }]} /></>);
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(close).toHaveBeenCalledOnce();
  expect(row).toHaveFocus();
});

it("keeps quick actions and submenus reachable and returns one level at a time", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<ActionContextMenu x={45} y={80} onClose={onClose} actions={[
    { type: "quick-actions", actions: [{ key: "copy", label: "复制", onSelect: vi.fn() }] },
    { type: "submenu", label: "样式", actions: [
      { label: "禁用", disabled: true, onSelect: vi.fn() },
      { label: "正文", onSelect: vi.fn() },
      { label: "标题", onSelect: vi.fn() },
    ] },
    { label: "删除记录", tone: "danger", onSelect: vi.fn() },
  ]} />);
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("button", { name: "复制" })).toHaveFocus();
  await user.keyboard("{ArrowDown}{ArrowRight}");
  expect(screen.getByRole("menuitem", { name: "正文" })).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "标题" })).toHaveFocus();
  await user.keyboard("{ArrowLeft}");
  const parent = screen.getByRole("menuitem", { name: "样式" });
  expect(parent).toHaveFocus();
  expect(parent).toHaveAttribute("aria-expanded", "false");
  await user.keyboard("{Enter}{Escape}");
  expect(onClose).not.toHaveBeenCalled();
  expect(parent).toHaveFocus();
  expect(screen.getByRole("separator")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledOnce();
});

it("bounds wide menus to the viewport and measures the rendered height", () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 260 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 300 });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(168);
  render(<ActionContextMenu wide x={259} y={296} onClose={vi.fn()} actions={[
    { type: "scroll-actions", actions: [{label: "多行标题", onSelect: vi.fn()}] },
  ]} />);
  const panel = screen.getByRole("menu").parentElement;
  expect(panel).toHaveStyle({ width: "236px", left: "12px", top: "120px" });
});
