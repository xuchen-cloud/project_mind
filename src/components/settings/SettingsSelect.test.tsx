import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { SettingsSelect } from "./SettingsSelect";

const choices = [{value:"",label:"关闭"}, {value:"broken",label:"不可用",disabled:true}];
it("shows a fixed value without a disclosure when every alternative is disabled", () => {
  const change = vi.fn();
  render(<SettingsSelect value="" label="默认用途" options={choices} onChange={change}/>);
  const trigger = screen.getByRole("combobox");
  expect(trigger).toBeDisabled();
  expect(trigger.querySelector("svg")).toBeNull();
  fireEvent.click(trigger);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(change).not.toHaveBeenCalled();
});
it("lets users leave a broken selection for its only enabled alternative", async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  render(<SettingsSelect value="broken" label="默认用途" options={choices} onChange={change}/>);
  await user.click(screen.getByRole("combobox"));
  await user.click(screen.getByRole("option",{name:"不可用"}));
  expect(change).not.toHaveBeenCalled();
  await user.click(screen.getByRole("option",{name:"关闭"}));
  expect(change).toHaveBeenCalledWith("");
});
it("skips disabled entries and commits only on keyboard confirmation", async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  render(<SettingsSelect value="" label="默认用途" options={[...choices,{value:"a",label:"模型一",group:"本地"}]} onChange={change}/>);
  await user.tab();
  await user.keyboard("{Enter}{ArrowDown}{Escape}");
  expect(change).not.toHaveBeenCalled();
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.keyboard("{Enter}{ArrowDown}{Enter}");
  expect(change).toHaveBeenCalledWith("a");
});

it("closes an open menu when a refresh removes the last alternative, without changing the value", async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  render(<button type="button">上一步</button>);
  const props = { label: "默认用途", value: "", onChange: change };
  const { rerender } = render(
    <SettingsSelect {...props} options={[...choices, { value: "a", label: "模型一" }]} />
  );
  render(<button type="button">下一步</button>);
  const trigger = screen.getByRole("combobox");
  await user.click(trigger);
  expect(screen.getByRole("listbox")).toBeVisible();
  rerender(<SettingsSelect {...props} options={choices} />);
  expect(trigger).toBeDisabled();
  expect(screen.queryByRole("listbox")).toBeNull();
  rerender(<SettingsSelect {...props} options={[]} />);
  expect(trigger).toHaveTextContent("暂无可选项");
  expect(trigger).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "上一步" }));
  await user.tab();
  expect(screen.getByRole("button", { name: "下一步" })).toHaveFocus();
  expect(change).not.toHaveBeenCalled();
});
