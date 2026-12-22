import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { SingleChoice } from "./SingleChoice";

it("keeps one selection and skips disabled filters during keyboard navigation", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  function Filters() {
    const [value, setValue] = useState("all");
    return <SingleChoice ariaLabel="范围" value={value} onValueChange={next => {
      setValue(next);
      onChange(next);
    }} options={[
      { value: "all", label: "全部项目" },
      { value: "open", label: "已打开", disabled: true },
      { value: "closed", label: "未打开" },
    ]} />;
  }
  render(<Filters />);
  const all = screen.getByRole("radio", { name: "全部项目" });
  const closed = screen.getByRole("radio", { name: "未打开" });
  await user.click(all);
  expect(all).toHaveAttribute("aria-checked", "true");
  await user.keyboard("{ArrowRight}");
  expect(closed).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(closed).toHaveAttribute("aria-checked", "true");
  expect(onChange.mock.calls).toEqual([["closed"]]);
});
