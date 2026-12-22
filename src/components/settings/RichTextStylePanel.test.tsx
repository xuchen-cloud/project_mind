import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cloneRichTextStyleSettings,
  createSystemFontSelection,
  DEFAULT_RICH_TEXT_STYLE_SETTINGS,
} from "../../lib/richTextStyle";
import type { RichTextStyleSettings } from "../../lib/types";
import { desktopApi } from "../../services/desktopApi";

const {
  mockRichTextStyleGet,
  mockRichTextStyleUpsert,
  mockListSystemFontFamilies,
  mockSetStatus,
  mockPushToast,
} = vi.hoisted(() => ({
  mockRichTextStyleGet: vi.fn(),
  mockRichTextStyleUpsert: vi.fn(),
  mockListSystemFontFamilies: vi.fn(),
  mockSetStatus: vi.fn(),
  mockPushToast: vi.fn(),
}));

vi.mock("../../services/projectMindApi", () => ({
  projectMindApi: {
    richTextStyleGet: mockRichTextStyleGet,
    richTextStyleUpsert: mockRichTextStyleUpsert,
  },
}));

vi.mock("../../services/desktopApi", () => ({
  desktopApi: {
    listSystemFontFamilies: mockListSystemFontFamilies,
  },
}));

vi.mock("../../state/feedback-store", () => ({
  useFeedbackStore: () => ({
    setStatus: mockSetStatus,
    pushToast: mockPushToast,
  }),
}));

import { RichTextStylePanel } from "./RichTextStylePanel";

let richTextStyleSnapshot: RichTextStyleSettings;

describe("RichTextStylePanel", () => {
  beforeEach(() => {
    mockRichTextStyleGet.mockReset();
    mockRichTextStyleUpsert.mockReset();
    mockListSystemFontFamilies.mockReset();
    mockSetStatus.mockReset();
    mockPushToast.mockReset();

    richTextStyleSnapshot = cloneRichTextStyleSettings(DEFAULT_RICH_TEXT_STYLE_SETTINGS);
    mockRichTextStyleGet.mockImplementation(async () => richTextStyleSnapshot);
    mockRichTextStyleUpsert.mockImplementation(async (input) => {
      richTextStyleSnapshot = cloneRichTextStyleSettings(input);
      return richTextStyleSnapshot;
    });
    mockListSystemFontFamilies.mockResolvedValue(["PingFang SC", "Segoe UI"]);
  });

  it("previews templates without saving until explicitly applied", async () => {
    const user = userEvent.setup();
    renderPanel();
    const compact = await screen.findByRole("button", { name: /紧凑/u });
    expect(mockListSystemFontFamilies).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    await user.click(compact);
    expect(compact).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent("预览中 · 尚未应用 · 紧凑");
    const preview = screen.getByLabelText("实时预览").querySelector(".rich-editor__surface");
    expect(preview).toHaveStyle({ "--rich-text-body-line-height": "1.4" });
    await new Promise((resolve) => setTimeout(resolve, 550));
    expect(mockRichTextStyleUpsert).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "应用排版" }));
    await waitFor(() => expect(mockRichTextStyleUpsert).toHaveBeenCalledTimes(1));
    expect(mockRichTextStyleUpsert.mock.calls[0][0].body.lineHeight).toBe(1.4);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已应用 · 紧凑"));
  });

  it("restores saved custom settings after trying multiple templates", async () => {
    richTextStyleSnapshot.body.fontSizePx = 17;
    richTextStyleSnapshot.body.paragraphSpacingBeforePx = 19;
    richTextStyleSnapshot.headings.h2SizePx = 21;
    richTextStyleSnapshot.list.lineHeight = 1.9;
    const saved = cloneRichTextStyleSettings(richTextStyleSnapshot);
    const user = userEvent.setup();
    renderPanel();
    await screen.findByRole("button", { name: /系统默认/u });
    expect(screen.getByRole("status")).toHaveTextContent("自定义");
    await user.click(screen.getByRole("button", { name: /书籍/u }));
    await user.click(screen.getByRole("button", { name: /系统默认/u }));
    expect(mockRichTextStyleUpsert).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "恢复已保存" }));
    expect(screen.getByRole("status")).toHaveTextContent("已应用 · 自定义");
    await user.click(screen.getByRole("button", { name: /高级设置/u }));
    expect(screen.getAllByRole("spinbutton")[0]).toHaveValue(17);
    expect(richTextStyleSnapshot).toEqual(saved);
    expect(mockRichTextStyleUpsert).not.toHaveBeenCalled();
  });

  it("applies the complete default profile only on request", async () => {
    richTextStyleSnapshot.body.fontSizePx = 17;
    richTextStyleSnapshot.body.paragraphSpacingBeforePx = 19;
    richTextStyleSnapshot.headings.h2SizePx = 27;
    richTextStyleSnapshot.list.lineHeight = 1.9;
    const user = userEvent.setup();
    const panel = renderPanel();
    await user.click(await screen.findByRole("button", { name: /系统默认/u }));
    expect(mockRichTextStyleUpsert).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "应用排版" }));
    panel.unmount();
    await waitFor(() => expect(mockRichTextStyleUpsert.mock.calls.at(-1)?.[0]).toEqual(DEFAULT_RICH_TEXT_STYLE_SETTINGS));
    expect(richTextStyleSnapshot).toEqual(DEFAULT_RICH_TEXT_STYLE_SETTINGS);
    expect(richTextStyleSnapshot.body.paragraphSpacingBeforePx).toBe(8);
  });

  it("loads system fonts on expansion and explicitly applies advanced changes", async () => {
    const user = userEvent.setup();
    renderPanel();
    const advanced = await screen.findByRole("button", { name: /高级设置/u });
    expect(advanced).toHaveAttribute("aria-expanded", "false");
    expect(mockListSystemFontFamilies).not.toHaveBeenCalled();
    await user.click(advanced);
    const bodyFontField = (await screen.findAllByRole("combobox"))[0];
    await waitFor(() => expect(mockListSystemFontFamilies).toHaveBeenCalled());
    await user.click(bodyFontField);
    await user.click(await screen.findByRole("option", { name: "系统字体 / Segoe UI" }));
    expect(mockRichTextStyleUpsert).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("自定义");
    await user.click(screen.getByRole("button", { name: "应用排版" }));
    await waitFor(() =>
      expect(mockRichTextStyleUpsert.mock.calls.at(-1)?.[0]).toMatchObject({
        body: expect.objectContaining({ fontFamily: createSystemFontSelection("Segoe UI") }),
      }),
    );
    expect(desktopApi.listSystemFontFamilies).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(/段落间距/u).length).toBeGreaterThan(0);
    expect(screen.getByText("四级字号")).toBeInTheDocument();
    expect(screen.getByText("H4")).toBeInTheDocument();
    expect(screen.getAllByText("默认与正文同号、加粗").length).toBeGreaterThan(0);
  });

  it("preserves the draft and saved custom settings after an apply failure", async () => {
    richTextStyleSnapshot.body.fontSizePx = 17;
    mockRichTextStyleUpsert.mockRejectedValueOnce(new Error("write failed"));
    const user = userEvent.setup();
    renderPanel();
    const book = await screen.findByRole("button", { name: /书籍/u });
    await user.click(book);
    await user.click(screen.getByRole("button", { name: "应用排版" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("已保留当前草稿");
    expect(book).toHaveAttribute("aria-pressed", "true");
    expect(richTextStyleSnapshot.body.fontSizePx).toBe(17);
    await user.click(screen.getByRole("button", { name: "应用排版" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已应用 · 书籍"));
    expect(mockRichTextStyleUpsert).toHaveBeenCalledTimes(2);
  });

  it("does not persist a template when the panel closes before applying", async () => {
    const user = userEvent.setup();
    const panel = renderPanel();
    await user.click(await screen.findByRole("button", { name: /舒展/u }));
    panel.unmount();
    expect(mockRichTextStyleUpsert).not.toHaveBeenCalled();
    expect(richTextStyleSnapshot).toEqual(DEFAULT_RICH_TEXT_STYLE_SETTINGS);
  });

});

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <RichTextStylePanel open />
    </QueryClientProvider>,
  );
}
