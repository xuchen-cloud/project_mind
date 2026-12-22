import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { SettingsDraftBoundary, useSettingsDraft } from "./useSettingsDraft";

function Form({ dirty, saving }: {dirty: boolean; saving?: boolean}) {
  useSettingsDraft(dirty, saving);
  return null;
}

it("keeps independent drafts protected until saved or explicitly discarded", async () => {
  const user = userEvent.setup();
  const leave = vi.fn();
  function Page({dirty, saving = false}: {dirty: boolean; saving?: boolean}) {
    return <SettingsDraftBoundary>{requestLeave => <>
      <Form dirty={false} saving={saving} />
      <Form dirty={dirty} />
      <button onClick={() => requestLeave(leave)}>切换设置</button>
    </>}</SettingsDraftBoundary>;
  }
  const view = render(<Page dirty saving />);
  const switchPage = screen.getByRole("button", { name: "切换设置" });
  await user.click(switchPage);
  expect(screen.queryByText("放弃更改")).toBeNull();
  await user.click(screen.getByText("返回设置"));
  view.rerender(<Page dirty />);
  await user.click(switchPage);
  await user.click(screen.getByText("继续编辑"));
  expect(leave).not.toHaveBeenCalled();
  await user.click(switchPage);
  await user.click(screen.getByText("放弃更改"));
  expect(leave).toHaveBeenCalledTimes(1);
  view.rerender(<Page dirty={false} />);
  await user.click(switchPage);
  expect(leave).toHaveBeenCalledTimes(2);
});
