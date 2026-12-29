import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { HomeRecordFilters } from "./HomeRecordFilters";

it("uses shared search and action controls without changing filter callbacks", () => {
  const onQuery = vi.fn();
  const onClearTag = vi.fn();
  const onClearFilters = vi.fn();
  const onCreate = vi.fn();
  render(<HomeRecordFilters title="最近记录" query="草稿" tag="设计" onQuery={onQuery}
    onClearTag={onClearTag} onClearFilters={onClearFilters} onCreate={onCreate} />);
  const search = screen.getByRole("textbox", { name: "搜索记录" });
  expect(search).toHaveAttribute("data-slot", "input");
  fireEvent.change(search, { target: { value: "新的关键词" } });
  expect(onQuery).toHaveBeenCalledWith("新的关键词");
  const tagFilter = screen.getByRole("button", { name: "清除标签筛选：设计" });
  expect(tagFilter).toHaveTextContent("# 设计");
  fireEvent.click(tagFilter);
  fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  const create = screen.getByRole("button", { name: "新增记录" });
  expect(create).toHaveAttribute("data-slot", "button");
  fireEvent.click(create);
  expect(onClearTag).toHaveBeenCalledOnce();
  expect(onClearFilters).toHaveBeenCalledOnce();
  expect(onCreate).toHaveBeenCalledOnce();
});
