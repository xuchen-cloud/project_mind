import { createRef, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Button, buttonVariants } from "./button";
import { Input } from "./input";
import { Checkbox } from "./checkbox";
import { cn } from "./utils";
import { Button as ProductButton, IconButton } from "../components";
import { ControlTooltips } from "../components/Tooltip";


it("keeps product typography and text color in separate merge groups", () => {
  expect(cn("text-ui", "text-text", "text-accent")).toBe("text-ui text-accent");
  expect(cn("text-body text-text", "text-caption")).toBe("text-text text-caption");
  expect(cn("h-8", "h-7")).toBe("h-7");
});

it("separates visual variants from size variants", () => {
  expect(buttonVariants({ variant: "outline", size: "default" })).toContain("shadcn-button--outline");
  expect(buttonVariants({ variant: "outline", size: "default" })).toContain("shadcn-button--size-default");
  expect(buttonVariants({ variant: "outline", size: "default" })).not.toContain("shadcn-button--default");
});

it("supports slot composition without nesting buttons and forwards refs", async () => {
  const user = userEvent.setup();
  const action = vi.fn();
  const ref = createRef<HTMLButtonElement>();
  render(<><Button asChild variant="outline"><a href="#record">打开记录</a></Button><Button ref={ref} onClick={action}>保存</Button></>);
  expect(screen.getByRole("link")).toHaveAttribute("data-slot", "button");
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(ref.current).toBe(screen.getByRole("button"));
  await user.click(ref.current!);
  expect(action).toHaveBeenCalledOnce();
});

it("preserves layout geometry classes, native input props, disabled and keyboard behavior", async () => {
  const user = userEvent.setup();
  const action = vi.fn();
  const ref = createRef<HTMLInputElement>();
  render(<><ProductButton variant="layout" size="layout" className="h-6 px-1 text-left" onClick={action}>菜单项</ProductButton>
    <Button variant="layout" size="layout" disabled onClick={action}>禁用项</Button>
    <Input ref={ref} data-appearance="layout" aria-label="名称" className="h-6 border-0" /></>);
  const item = screen.getByRole("button", { name: "菜单项" });
  expect(item).toHaveClass("shadcn-button--layout", "shadcn-button--size-layout", "h-6", "px-1");
  expect(item).not.toHaveClass("h-8", "px-3");
  await user.tab(); await user.keyboard("{Enter}");
  expect(action).toHaveBeenCalledOnce();
  await user.tab();
  expect(ref.current).toHaveFocus();
  await user.type(ref.current!, "笔记");
  expect(ref.current).toHaveValue("笔记");
  expect(ref.current).toHaveAttribute("data-appearance", "layout");
});

it("uses a controlled accessible checkbox for Space and click without duplicate events", async () => {
  const user = userEvent.setup();
  const changed = vi.fn();
  function Control() {
    const [checked, setChecked] = useState(false);
    return <Checkbox aria-label="完成待办" checked={checked} onCheckedChange={value => { setChecked(value === true); changed(value); }} />;
  }
  render(<Control />);
  const checkbox = screen.getByRole("checkbox");
  await user.tab(); await user.keyboard(" ");
  expect(checkbox).toBeChecked();
  await user.click(checkbox);
  expect(checkbox).not.toBeChecked();
  expect(changed.mock.calls).toEqual([[true], [false]]);
});

it("shows a named modern tooltip on keyboard focus and leaves classic titles native", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<IconButton title="打开历史"><span>⌛</span></IconButton>);
  expect(screen.getByRole("button", { name: "打开历史" })).toHaveAttribute("title", "打开历史");
  rerender(<ControlTooltips enabled><IconButton title="打开历史"><span>⌛</span></IconButton></ControlTooltips>);
  const button = screen.getByRole("button", { name: "打开历史" });
  expect(button).not.toHaveAttribute("title");
  fireEvent.focus(button);
  expect(await screen.findByRole("tooltip")).toHaveTextContent("打开历史");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});


it("does not open a focus tooltip when focus returns to a menu trigger", async () => {
  const user = userEvent.setup();
  render(<ControlTooltips enabled><IconButton title="待办选项" aria-haspopup="menu"><span>选项</span></IconButton></ControlTooltips>);
  await user.tab();
  expect(screen.getByRole("button", { name: "待办选项" })).toHaveFocus();
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});
