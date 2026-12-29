import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RangeInput } from "./RangeInput";

it("keeps the native slider and its fill in sync for nonzero minima", () => {
  const onChange = vi.fn();
  const { rerender } = render(<RangeInput aria-label="字幕行数" min={2} max={8} value={5} onChange={onChange} />);
  const slider = screen.getByRole("slider", { name: "字幕行数" });
  expect(slider).toHaveValue("5");
  expect(slider.style.getPropertyValue("--range-progress")).toBe("50%");
  rerender(<RangeInput aria-label="字幕行数" min={2} max={8} value={2} onChange={onChange} />);
  expect(slider.style.getPropertyValue("--range-progress")).toBe("0%");
});
