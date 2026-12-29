import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: { bindingGet: async () => ({ workspaceId: "fixture-workspace", generation: "open-1" }) } }));
import { fireEvent, render as baseRender, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EntityTagEditor } from "./EntityTagEditor";
import { TagAutocompletePicker } from "./TagAutocompletePicker";
import { DocumentImportTagDialog } from "../document/DocumentImportTagDialog";

const apiMocks = vi.hoisted(() => ({
  projectTagUpsert: vi.fn(),
}));

vi.mock("../../services/projectMindApi", () => ({
  projectMindApi: apiMocks,
}));

function render(ui: ReactElement) {
  const client = new QueryClient();
  client.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
  return baseRender(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}

describe("EntityTagEditor", () => {
  beforeEach(() => {
    apiMocks.projectTagUpsert.mockReset();
  });

  it("uses the same hash chip in display and edit modes, with removal only when editing", () => {
    const tags = [{ id: 7, label: "人生意义", colorKey: "red" as const }];
    const { rerender, container } = render(<EntityTagEditor tags={tags} availableTags={[]} mode="display" onChange={vi.fn()} />);
    expect(container.querySelector(".entity-tag-chip")?.textContent).toBe("#人生意义");
    expect(screen.queryByRole("button", { name: "移除标签 人生意义" })).not.toBeInTheDocument();
    expect(container.querySelector("svg")).toBeNull();
    rerender(<EntityTagEditor tags={tags} availableTags={[]} mode="full" onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "移除标签 人生意义" })).toHaveClass("entity-tag-chip");
    expect(screen.getByRole("button", { name: "移除标签 人生意义" })).toHaveAttribute("data-variant", "layout");
    expect(screen.getByPlaceholderText("新增标签")).toHaveAttribute("data-slot", "input");
    expect(screen.getByPlaceholderText("新增标签").closest("label")).toHaveClass("entity-tag-chip");
  });

  it("renders recommendations outside the clipping card and keeps selection working", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = render(<div style={{ overflow: "clip", isolation: "isolate" }}>
      <EntityTagEditor availableTags={[{ id: 7, label: "人生意义", colorKey: "red", usageCount: 0, createdAt: "", updatedAt: "" }]}
        tags={[]} onChange={onChange} />
    </div>);
    await user.type(screen.getByPlaceholderText("新增标签"), "人");
    const suggestion = screen.getByRole("option", { name: "人生意义" });
    expect(container.contains(suggestion)).toBe(false);
    await user.click(suggestion);
    expect(onChange).toHaveBeenCalledWith([7]);
    expect(apiMocks.projectTagUpsert).not.toHaveBeenCalled();
  });

  it("selects recommendations with arrow keys while retaining input focus", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<EntityTagEditor tags={[]} availableTags={[
      { id: 1, label: "项目甲", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
      { id: 2, label: "项目乙", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
    ]} onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: "新增标签" });
    await user.type(input, "项目{ArrowDown}");
    expect(input).toHaveFocus();
    expect(screen.getByRole("option", { name: "项目乙" })).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "项目乙" }).id);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([2]));
  });

  it("does not apply a hidden recommendation when Enter is pressed on an empty input", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<EntityTagEditor tags={[]} availableTags={[
      { id: 1, label: "项目", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
    ]} onChange={onChange} />);
    await user.type(screen.getByRole("combobox"), "{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    expect(apiMocks.projectTagUpsert).not.toHaveBeenCalled();
  });

  it("prioritizes a full label over earlier partial matches even beyond the suggestion limit", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const tags = ["项目甲", "项目乙", "项目丙", "项目丁", "项目戊", "项目"].map((label, id) => ({
      id, label, colorKey: "blue" as const, usageCount: 0, createdAt: "", updatedAt: "",
    }));
    render(<EntityTagEditor tags={[]} availableTags={tags} onChange={onChange} />);
    await user.type(screen.getByRole("combobox"), "项目");
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent(/^#项目$/);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith([5]);
  });

  it("does not commit Enter during IME composition", () => {
    const onChange = vi.fn();
    const onPendingChange = vi.fn();
    render(<EntityTagEditor tags={[]} availableTags={[]} onChange={onChange} onPendingChange={onPendingChange} />);
    const input = screen.getByPlaceholderText("新增标签");
    fireEvent.change(input, { target: { value: "中文" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(apiMocks.projectTagUpsert).not.toHaveBeenCalled();
    expect(onPendingChange).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps file import recommendations outside clipping containers and names removal actions", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = render(<div style={{ overflow: "hidden" }}><TagAutocompletePicker projectId={null}
      availableTags={[
        { id: 1, label: "预算", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
        { id: 2, label: "合同", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
      ]} selectedTagIds={[1]} onChange={onChange} /></div>);
    expect(screen.getByRole("button", { name: "移除标签 预算" })).toBeInTheDocument();
    await user.type(screen.getByRole("combobox", { name: "新增标签" }), "合");
    const suggestion = screen.getByRole("option", { name: "合同" });
    expect(container.contains(suggestion)).toBe(false);
    await user.click(suggestion);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([1, 2]));
  });

  it("uses the shared keyboard selection in file import and preserves selected order", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TagAutocompletePicker projectId={null} availableTags={[
      { id: 1, label: "预算", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
      { id: 2, label: "合同甲", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
      { id: 3, label: "合同乙", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
      { id: 4, label: "合同丙", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
      { id: 5, label: "预算明细", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" },
    ]} selectedTagIds={[3, 1]} placeholder="#输入或选择标签" onChange={onChange} />);
    expect(screen.getAllByRole("button", { name: /移除标签/ }).map((node) => node.getAttribute("aria-label")))
      .toEqual(["移除标签 合同乙", "移除标签 预算"]);
    const input = screen.getByPlaceholderText("#输入或选择标签");
    await user.type(input, "预算");
    expect(input).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    await user.type(input, "合同{ArrowDown}{Enter}");
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([3, 1, 4]));
  });

  it("consumes Escape with a tag draft but lets the next Escape dismiss its host", async () => {
    const user = userEvent.setup();
    const onEscape = vi.fn();
    render(<div onKeyDown={(event) => { if (event.key === "Escape") onEscape(); }}>
      <TagAutocompletePicker projectId={null} availableTags={[]} selectedTagIds={[]} onChange={vi.fn()} />
    </div>);
    const input = screen.getByPlaceholderText("#标签");
    await user.type(input, "新标签{Escape}");
    expect(input).toHaveValue("");
    expect(onEscape).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onEscape).toHaveBeenCalledOnce();
  });

  it("shows file import creation errors and retains the draft for retry", async () => {
    const user = userEvent.setup();
    apiMocks.projectTagUpsert.mockRejectedValueOnce(new Error("标签保存失败"));
    render(<TagAutocompletePicker projectId={null} availableTags={[]} selectedTagIds={[]} onChange={vi.fn()} />);
    const input = screen.getByPlaceholderText("#标签");
    await user.type(input, "新标签{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("标签保存失败");
    expect(input).toHaveValue("新标签");
  });

  it("keeps newly created file import tags visible and invokes the creation callback", async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    apiMocks.projectTagUpsert.mockResolvedValueOnce({ id: 8, label: "新标签", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" });
    function ControlledPicker() {
      const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
      return <TagAutocompletePicker projectId={null} availableTags={[]} selectedTagIds={selectedTagIds}
        onChange={setSelectedTagIds} onCreated={onCreated} />;
    }
    render(<ControlledPicker />);
    await user.type(screen.getByPlaceholderText("#标签"), "新标签{Enter}");
    expect(await screen.findByRole("button", { name: "移除标签 新标签" })).toBeInTheDocument();
    expect(onCreated).toHaveBeenCalledOnce();
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 8 }));
  });

  it("clears a file import tag draft before Escape dismisses the actual dialog", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DocumentImportTagDialog projectId={null} paths={["/a/" + "long-path".repeat(100) + ".md"]}
      tags={[]} selectedTagIds={[]} onChangeSelectedTagIds={vi.fn()} onClose={onClose} onConfirm={vi.fn()} />);
    expect(screen.getByText("所选标签将应用到全部 1 个文件。")).toBeInTheDocument();
    const input = screen.getByPlaceholderText("#输入或选择标签");
    await user.type(input, "草稿{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("waits for pending tag creation before starting file import", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    let finish!: (tag: unknown) => void;
    apiMocks.projectTagUpsert.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<DocumentImportTagDialog projectId={null} paths={["/a.md"]} tags={[]} selectedTagIds={[]}
      onChangeSelectedTagIds={vi.fn()} onClose={vi.fn()} onConfirm={onConfirm} />);
    await user.type(screen.getByPlaceholderText("#输入或选择标签"), "新标签{Enter}");
    const confirm = screen.getByRole("button", { name: "开始导入" });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    finish({ id: 8, label: "新标签", colorKey: "blue", usageCount: 0, createdAt: "", updatedAt: "" });
    await waitFor(() => expect(confirm).toBeEnabled());
  });

  it("creates workspace-scoped tags with a null project id", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onCreated = vi.fn();
    apiMocks.projectTagUpsert.mockResolvedValueOnce({
      id: 7,
      label: "预算",
      colorKey: "amber",
      usageCount: 0,
      createdAt: "",
      updatedAt: "",
    });

    render(
      <EntityTagEditor
        projectId={null}
        availableTags={[]}
        tags={[]}
        onChange={onChange}
        onCreated={onCreated}
      />,
    );

    await user.type(screen.getByPlaceholderText("新增标签"), "预算{Enter}");

    await waitFor(() => {
      expect(apiMocks.projectTagUpsert).toHaveBeenCalledWith({
        projectId: null,
        label: "预算",
        colorKey: "amber",
      }, { workspaceId: "fixture-workspace", generation: "open-1" });
    });
    expect(onChange).toHaveBeenCalledWith([7]);
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 7, label: "预算" }));
  });

  it("commits a tag with Tab and keeps focus on the tag input", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onCommitNavigation = vi.fn();
    apiMocks.projectTagUpsert.mockResolvedValueOnce({
      id: 8,
      label: "合同",
      colorKey: "blue",
      usageCount: 0,
      createdAt: "",
      updatedAt: "",
    });

    render(
      <EntityTagEditor
        projectId={1}
        availableTags={[]}
        tags={[]}
        onChange={onChange}
        onCommitNavigation={onCommitNavigation}
      />,
    );

    const input = screen.getByPlaceholderText("新增标签");
    await user.type(input, "合同{Tab}");

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith([8]);
    });
    expect(onCommitNavigation).toHaveBeenCalledWith("tab");
    expect(input).toHaveFocus();
  });

  it("commits a tag with Enter and requests enter navigation", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onCommitNavigation = vi.fn();
    apiMocks.projectTagUpsert.mockResolvedValueOnce({
      id: 9,
      label: "复盘",
      colorKey: "teal",
      usageCount: 0,
      createdAt: "",
      updatedAt: "",
    });

    render(
      <EntityTagEditor
        projectId={1}
        availableTags={[]}
        tags={[]}
        onChange={onChange}
        onCommitNavigation={onCommitNavigation}
      />,
    );

    await user.type(screen.getByPlaceholderText("新增标签"), "复盘{Enter}");

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith([9]);
    });
    expect(onCommitNavigation).toHaveBeenCalledWith("enter");
  });

  it("does not navigate when Tag creation fails", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onCommitNavigation = vi.fn();
    const onCommitSettled = vi.fn();
    apiMocks.projectTagUpsert.mockRejectedValueOnce(new Error("保存失败"));

    render(
      <EntityTagEditor
        projectId={1}
        availableTags={[]}
        tags={[]}
        onChange={onChange}
        onCommitNavigation={onCommitNavigation}
        onCommitSettled={onCommitSettled}
      />,
    );

    await user.type(screen.getByPlaceholderText("新增标签"), "失败标签{Enter}");

    await waitFor(() =>
      expect(onCommitSettled).toHaveBeenCalledWith(expect.objectContaining({ message: "保存失败" })),
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(onCommitNavigation).not.toHaveBeenCalled();
  });

  it("keeps empty Tab as normal browser focus navigation", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onCommitNavigation = vi.fn();

    render(
      <>
        <EntityTagEditor
          projectId={1}
          availableTags={[]}
          tags={[]}
          onChange={onChange}
          onCommitNavigation={onCommitNavigation}
        />
        <button type="button">下一个控件</button>
      </>,
    );

    screen.getByPlaceholderText("新增标签").focus();
    await user.keyboard("{Tab}");

    expect(onChange).not.toHaveBeenCalled();
    expect(onCommitNavigation).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "下一个控件" })).toHaveFocus();
  });
});
