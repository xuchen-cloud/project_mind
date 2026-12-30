import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TodoPrioritySelector } from "./TodoPrioritySelector";
import { TODO_PRIORITY_OPTIONS } from "./todo-utils";

it("preserves the four color segments with accessible names and exposes the current selection", () => {
  const change = vi.fn();
  const view = render(<TodoPrioritySelector value="not_urgent_important" onChange={change} />);
  for (const option of TODO_PRIORITY_OPTIONS) {
    const button = screen.getByRole("button", { name: option.optionLabel });
    expect(button).not.toHaveTextContent(option.code);
    expect(button).toHaveAttribute("title", option.optionLabel);
    expect(button).toHaveAttribute("aria-pressed", String(option.value === "not_urgent_important"));
  }
  fireEvent.click(screen.getByRole("button", { name: TODO_PRIORITY_OPTIONS[0].optionLabel }));
  expect(change).toHaveBeenCalledWith(TODO_PRIORITY_OPTIONS[0].value);
  view.rerender(<TodoPrioritySelector value="not_urgent_important" onChange={change} disabled />);
  expect(screen.getByRole("button", { name: TODO_PRIORITY_OPTIONS[0].optionLabel })).toBeDisabled();
});
