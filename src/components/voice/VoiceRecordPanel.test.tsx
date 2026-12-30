import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  playbackGet: vi.fn(),
  recoveryGet: vi.fn(),
  recoveryRetry: vi.fn(),
  settingsGet: vi.fn(),
  confirmRecovery: vi.fn(),
  diarizationGet: vi.fn(),
  diarizationStart: vi.fn(),
  diarizationModelStatusGet: vi.fn(),
  speakerRename: vi.fn(),
  speakerLinkContact: vi.fn(),
  contactSearch: vi.fn(),
  transcriptList: vi.fn(),
  minutesGet: vi.fn(),
  minutesGenerate: vi.fn(),
  toFileUrl: vi.fn((path: string) => `asset://${path}`),
  play: vi.fn(async () => undefined),
  pause: vi.fn(),
  seek: vi.fn(),
  load: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  position: 0,
  created: vi.fn(),
  disposed: vi.fn(),
  setSpeed: vi.fn(),
}));

vi.mock("../../services/voiceApi", () => ({
  voiceApi: { settingsGet: mocks.settingsGet, diarizationGet: mocks.diarizationGet, diarizationStart: mocks.diarizationStart, diarizationModelStatusGet: mocks.diarizationModelStatusGet, speakerRename: mocks.speakerRename, speakerLinkContact: mocks.speakerLinkContact, recoveryGet: mocks.recoveryGet, recoveryRetry: mocks.recoveryRetry, playbackGet: mocks.playbackGet, transcriptList: mocks.transcriptList, minutesGet: mocks.minutesGet, minutesGenerate: mocks.minutesGenerate },
}));

vi.mock("../../services/projectMindApi", () => ({ projectMindApi: { contactSearch: mocks.contactSearch } }));

vi.mock("../../services/desktopApi", () => ({
  desktopApi: { toFileUrl: mocks.toFileUrl, confirm: mocks.confirmRecovery },
}));

vi.mock("../../lib/voice-player", () => ({
  VoicePlayer: class {
    constructor() { mocks.created(); }
    duration = 60;
    get position() { return mocks.position; }
    load(...args: unknown[]) { return mocks.load(...args); }
    play() { return mocks.play(); }
    pause() { mocks.pause(); }
    seek(position: number) { mocks.seek(position); }
    setSpeed(rate: number) { mocks.setSpeed(rate); }
    dispose() { mocks.disposed(); }
  },
}));

class FakeAudio {
  currentTime = 0;
  paused = true;
  playbackRate = 1;
  volume = 1;
  preload = "";
  preservesPitch = true;
  constructor(public src: string) {}
  play() {
    this.paused = false;
    return mocks.play();
  }
  pause() {
    this.paused = true;
    mocks.pause();
  }
  removeAttribute() {}
  load() {}
}

import { useLayoutMode } from "../../state/layout-mode";
import { VoiceRecordPanel } from "./VoiceRecordPanel";
import { createProjectMindQueryClient } from "../../lib/queryClient";

describe("VoiceRecordPanel", () => {
  beforeEach(() => {
    vi.stubGlobal("Audio", FakeAudio);
    mocks.diarizationGet.mockReset().mockResolvedValue(null);
    mocks.diarizationStart.mockReset().mockResolvedValue(null);
    mocks.speakerRename.mockReset();
    mocks.speakerLinkContact.mockReset();
    mocks.contactSearch.mockReset().mockResolvedValue([]);
    mocks.diarizationModelStatusGet.mockReset().mockResolvedValue({ ready: false, detail: "模型未导入" });
    mocks.playbackGet.mockReset();
    mocks.recoveryGet.mockReset().mockResolvedValue([]);
    mocks.recoveryRetry.mockReset().mockResolvedValue(undefined);
    mocks.settingsGet.mockReset().mockResolvedValue({ speechProfile: { kind: "paraformer", credentialProfileId: 42 } });
    mocks.confirmRecovery.mockReset().mockResolvedValue(true);
    mocks.transcriptList.mockReset();
    mocks.minutesGet.mockReset().mockResolvedValue({ sessionId: "session-one", version: 1, content: "## 摘要\n讨论了发布计划。", status: "ready", error: null });
    mocks.minutesGenerate.mockReset().mockResolvedValue({ sessionId: "session-one", version: 1, content: "## 摘要\n讨论了发布计划。", status: "pending", error: null });
    mocks.toFileUrl.mockClear();
    mocks.position = 0;
    mocks.created.mockClear();
    mocks.disposed.mockClear();
    mocks.setSpeed.mockClear();
    mocks.play.mockClear();
    mocks.pause.mockClear();
    mocks.seek.mockClear();
    mocks.load.mockReset().mockResolvedValue(undefined);
    mocks.transcriptList.mockResolvedValue({ segments: [], nextCursor: null });
    mocks.playbackGet.mockResolvedValue({
      sessionId: "session-one",
      phase: "ended",
      chunks: [
        { source: "microphone", epoch: 1, startMs: 600, durationMs: 59_400, path: "/voice/mic.wav" },
        { source: "system", epoch: 1, startMs: 180, durationMs: 59_820, path: "/voice/system.wav" },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("现代录音阅读区", () => {
    beforeEach(() => { useLayoutMode.setState({ mode: "modern" }); });
    afterEach(() => { useLayoutMode.setState({ mode: "classic" }); });
    function openReader() {
      const copy = vi.fn(async () => undefined);
      render(<QueryClientProvider client={createProjectMindQueryClient()}>
        <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} onCopyMinutes={copy} />
      </QueryClientProvider>);
      return copy;
    }

    it("说话人默认紧凑展示，按需编辑并在收起后保留草稿与关联提醒", async () => {
      mocks.diarizationGet.mockResolvedValue({ sessionId: "session-one", revision: 1, status: "ready", error: null,
        speakers: [{ id: 1, name: "小明", contactId: 9, association: "automatic", voiceprintReady: true }], turns: [] });
      openReader();
      fireEvent.mouseDown(await screen.findByRole("tab", { name: "说话人" }));
      const edit = await screen.findByRole("button", { name: "编辑说话人1" });
      expect(edit).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("textbox", { name: "说话人1的名称" })).not.toBeInTheDocument();
      expect(screen.getByText("自动匹配联系人")).toBeInTheDocument();
      expect(mocks.speakerLinkContact).not.toHaveBeenCalled();
      fireEvent.click(edit);
      expect(screen.getByRole("button", { name: "收起说话人1" })).toHaveAttribute("aria-expanded", "true");
      expect(screen.queryByRole("button", { name: "编辑说话人1" })).not.toBeInTheDocument();
      const input = screen.getByRole("textbox", { name: "说话人1的名称" });
      expect(screen.getByText("修改自定义名称将解除联系人关联。")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "确认并记住声音" })).toBeInTheDocument();
      fireEvent.change(input, { target: { value: "小红" } });
      fireEvent.click(screen.getByRole("button", { name: "收起说话人1" }));
      expect(screen.getByRole("button", { name: "编辑说话人1" })).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("textbox", { name: "说话人1的名称" })).not.toBeInTheDocument();
      fireEvent.click(edit);
      expect(screen.getByRole("textbox", { name: "说话人1的名称" })).toHaveValue("小红");
    });

    it("优先展示纪要，切换原文、搜索、定位和收起均保留播放器", async () => {
      mocks.transcriptList.mockResolvedValue({ segments: [
        { id: "s1", startMs: 1000, endMs: 5000, text: "安排下周会议。" },
        { id: "s2", startMs: 7000, endMs: 9000, text: "周五发布。" },
      ], nextCursor: null });
      const copy = openReader();
      expect(await screen.findByRole("tab", { name: "会议纪要" })).toHaveAttribute("aria-selected", "true");
      fireEvent.click(await screen.findByRole("button", { name: "复制到正文" }));
      expect(copy).toHaveBeenCalledWith("## 摘要\n讨论了发布计划。");
      expect(mocks.transcriptList).not.toHaveBeenCalled();
      fireEvent.mouseDown(screen.getByRole("tab", { name: "转写原文" }));
      await screen.findByText("周五发布。");
      fireEvent.click(screen.getByRole("button", { name: "搜索原文" }));
      const input = screen.getByRole("textbox", { name: "搜索原文" });
      fireEvent.change(input, { target: { value: "周五" } });
      expect(screen.getByText("周五").tagName).toBe("MARK");
      expect(screen.queryByText("安排下周会议。")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "定位到 0:07" }));
      expect(mocks.seek).toHaveBeenCalledWith(7);
      expect(screen.getByRole("button", { name: "定位到 0:07" })).toHaveAttribute("aria-current", "true");
      fireEvent.keyDown(input, { key: "Escape" });
      expect(screen.getByText("安排下周会议。")).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "收起录音详情" }));
      expect(screen.queryByRole("tablist")).toBeNull();
      expect(screen.getByRole("button", { name: "播放录音" })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "展开录音详情" }));
      expect(screen.getByRole("tab", { name: "转写原文" })).toHaveAttribute("aria-selected", "true");
      expect(mocks.created).toHaveBeenCalledTimes(1);
    });

    it("句子本身支持点击和键盘定位，选择原文不会改变播放位置", async () => {
      mocks.transcriptList.mockResolvedValue({ segments: [
        { id: "s1", startMs: 7000, endMs: 9000, text: "周五发布。" },
      ], nextCursor: null });
      openReader();
      fireEvent.mouseDown(await screen.findByRole("tab", { name: "转写原文" }));
      const sentence = await screen.findByRole("button", { name: "定位到 0:07" });
      expect(sentence.tagName).toBe("SPAN");
      expect(sentence).toHaveTextContent("周五发布。");
      expect(sentence).toHaveAttribute("tabindex", "0");
      expect(screen.getByRole("region", { name: "语音转写" })).not.toHaveTextContent("0:07");
      fireEvent.click(sentence);
      expect(mocks.seek).toHaveBeenLastCalledWith(7);
      expect(sentence).toHaveAttribute("aria-current", "true");
      expect(sentence.closest("li")).not.toHaveAttribute("aria-current");
      mocks.seek.mockClear();
      fireEvent.keyDown(sentence, { key: "Enter" });
      fireEvent.keyDown(sentence, { key: " " });
      expect(mocks.seek).toHaveBeenCalledTimes(2);
      expect(mocks.seek).toHaveBeenLastCalledWith(7);
      mocks.seek.mockClear();
      const selection = window.getSelection()!;
      const range = document.createRange();
      range.selectNodeContents(sentence);
      selection.removeAllRanges();
      selection.addRange(range);
      try {
        expect(selection.toString()).toBe("周五发布。");
        fireEvent.click(sentence);
        expect(mocks.seek).not.toHaveBeenCalled();
      } finally {
        selection.removeAllRanges();
      }
    });

    it("连续说话人的姓名仅在轮次开头显示，跨页延续且过滤后保留姓名", async () => {
      mocks.diarizationGet.mockResolvedValue({ sessionId: "session-one", revision: 1, status: "ready", error: null,
        speakers: [{ id: 1, name: "小明", contactId: null, association: null, voiceprintReady: false },
          { id: 2, name: "小红", contactId: null, association: null, voiceprintReady: false }],
        turns: [{ startMs: 1000, endMs: 10000, speakerId: 1 }, { startMs: 10000, endMs: 16000, speakerId: 2 },
          { startMs: 16000, endMs: 19000, speakerId: 1 }] });
      mocks.transcriptList.mockResolvedValueOnce({ segments: [
        { id: "s1", startMs: 1000, endMs: 3000, text: "安排会议。" },
        { id: "s2", startMs: 4000, endMs: 6000, text: "周五发布。" },
      ], nextCursor: { startMs: 4000, id: "s2" } }).mockResolvedValue({ segments: [
        { id: "s3", startMs: 7000, endMs: 9000, text: "准备材料。" },
        { id: "s4", startMs: 10000, endMs: 13000, text: "我来确认。" },
        { id: "s5", startMs: 16000, endMs: 18000, text: "谢谢。" },
      ], nextCursor: null });
      openReader();
      fireEvent.mouseDown(await screen.findByRole("tab", { name: "转写原文" }));
      await screen.findByText("周五发布。");
      const transcript = screen.getByRole("region", { name: "语音转写" });
      await waitFor(() => expect(transcript.querySelectorAll("strong")).toHaveLength(1));
      expect(transcript.querySelector("strong")).toHaveTextContent("小明");
      fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
      await screen.findByText("谢谢。");
      expect(Array.from(transcript.querySelectorAll("strong"), node => node.textContent)).toEqual(["小明：", "小红：", "小明："]);
      expect(transcript).not.toHaveTextContent(/0:0[147]/);
      fireEvent.click(screen.getByRole("button", { name: "搜索原文" }));
      fireEvent.change(screen.getByRole("textbox", { name: "搜索原文" }), { target: { value: "周五" } });
      expect(transcript.querySelectorAll("strong")).toHaveLength(1);
      expect(transcript.querySelector("strong")).toHaveTextContent("小明");
      const sentence = screen.getByRole("button", { name: "定位到 0:04" });
      expect(sentence.querySelector("mark")).toHaveTextContent("周五");
      expect(sentence).toHaveTextContent("周五发布。");
      expect(screen.queryByText("安排会议。")).toBeNull();
    });

    it("同名的两位说话人分段展示，复制发言时保留姓名分隔符", async () => {
      mocks.diarizationGet.mockResolvedValue({ status: "ready",
        speakers: [{ id: 1, name: "小林" }, { id: 2, name: "小林" }],
        turns: [{ startMs: 0, endMs: 2000, speakerId: 1 }, { startMs: 2000, endMs: 4000, speakerId: 2 }] });
      mocks.transcriptList.mockResolvedValue({ segments: [
        { id: "s1", startMs: 0, endMs: 2000, text: "周五可以吗？" },
        { id: "s2", startMs: 2000, endMs: 4000, text: "可以。" },
      ], nextCursor: null });
      openReader();
      fireEvent.mouseDown(await screen.findByRole("tab", { name: "转写原文" }));
      await screen.findByText("可以。");
      await waitFor(() => expect(screen.getAllByRole("listitem").map(item => item.textContent))
        .toEqual(["小林：周五可以吗？", "小林：可以。"]));
    });

    it("无说话人的短句跨页自然合段，句子定位独立且长停顿另起一段", async () => {
      mocks.transcriptList.mockResolvedValueOnce({ segments: [
        { id: "first", startMs: 1000, endMs: 2000, text: "先确认计划。" },
      ], nextCursor: { startMs: 1000, id: "first" } }).mockResolvedValue({ segments: [
        { id: "second", startMs: 2200, endMs: 3000, text: "再安排发布。" },
        { id: "later", startMs: 6100, endMs: 7000, text: "休息后继续。" },
      ], nextCursor: null });
      openReader();
      fireEvent.mouseDown(await screen.findByRole("tab", { name: "转写原文" }));
      const first = await screen.findByRole("button", { name: "定位到 0:01" });
      fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
      const second = await screen.findByRole("button", { name: "定位到 0:02" });
      const later = screen.getByRole("button", { name: "定位到 0:06" });
      expect(first.closest("li")).toBe(second.closest("li"));
      expect(later.closest("li")).not.toBe(first.closest("li"));
      expect(screen.getByRole("region", { name: "语音转写" }).querySelectorAll("li")).toHaveLength(2);
      fireEvent.click(second);
      expect(mocks.seek).toHaveBeenLastCalledWith(2.2);
      expect(second).toHaveAttribute("aria-current", "true");
      expect(first).not.toHaveAttribute("aria-current");
      expect(later).not.toHaveAttribute("aria-current");
      fireEvent.change(screen.getByRole("slider", { name: "录音进度" }), { target: { value: "1500" } });
      expect(mocks.seek).toHaveBeenLastCalledWith(1.5);
      expect(first).toHaveAttribute("aria-current", "true");
      expect(second).not.toHaveAttribute("aria-current");
      expect(later).not.toHaveAttribute("aria-current");
    });

    it("连续讲话优先在句末换段，长时间没有标点也不会一直拼接", async () => {
      const lines = ["第一句。", "第二句。", "第三句。", "接下来，", "我们继续。", "录音".repeat(40), "转写".repeat(40), "下一段。"];
      mocks.transcriptList.mockResolvedValue({
        segments: lines.map((text, i) => ({ id: String(i), startMs: i * 1000, endMs: i * 1000 + 900, text })),
        nextCursor: null,
      });
      openReader();
      fireEvent.mouseDown(await screen.findByRole("tab", { name: "转写原文" }));
      await screen.findByText("下一段。");
      const paragraphs = screen.getByRole("region", { name: "语音转写" }).querySelectorAll("li");
      expect(Array.from(paragraphs, item => item.textContent)).toEqual([
        lines.slice(0, 5).join(""), lines.slice(5, 7).join(""), lines[7],
      ]);
    });

    it("空说话人识别结果不显示未确定，搜索时不跨未命中句合段", async () => {
      mocks.diarizationGet.mockResolvedValue({ sessionId: "session-one", revision: 1, status: "ready", error: null,
        speakers: [], turns: [] });
      mocks.transcriptList.mockResolvedValue({ segments: [
        { id: "first", startMs: 1000, endMs: 2000, text: "确认计划。" },
        { id: "middle", startMs: 2200, endMs: 3000, text: "准备材料。" },
        { id: "last", startMs: 3200, endMs: 4000, text: "确认发布。" },
      ], nextCursor: null });
      openReader();
      fireEvent.mouseDown(await screen.findByRole("tab", { name: "转写原文" }));
      await screen.findByText("确认发布。");
      await waitFor(() => expect(mocks.diarizationGet).toHaveBeenCalled());
      const transcript = screen.getByRole("region", { name: "语音转写" });
      expect(transcript).not.toHaveTextContent("未确定");
      expect(transcript.querySelector("strong")).toBeNull();
      expect(transcript.querySelectorAll("li")).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "搜索原文" }));
      fireEvent.change(screen.getByRole("textbox", { name: "搜索原文" }), { target: { value: "确认" } });
      expect(screen.queryByText("准备材料。")).toBeNull();
      expect(screen.getByRole("button", { name: "定位到 0:01" }).closest("li"))
        .not.toBe(screen.getByRole("button", { name: "定位到 0:03" }).closest("li"));
      expect(transcript.querySelectorAll("li")).toHaveLength(2);
    });

    it("按引用毫秒打开原文、回到完整记录，复制到正文只写入纪要", async () => {
      mocks.minutesGet.mockResolvedValue({ sessionId: "session-one", version: 2, status: "ready",
        content: "## 摘要\n周五 9:30 发布。[[t:17321]]" });
      mocks.transcriptList.mockResolvedValue({ segments: [
        { id: "later", startMs: 17321, endMs: 21000, text: "我们周五上午九点半发布。" },
      ], nextCursor: null });
      const copy = openReader();
      fireEvent.click(await screen.findByRole("button", { name: "复制到正文" }));
      expect(copy).toHaveBeenCalledWith("## 摘要\n周五 9:30 发布。");
      fireEvent.click(screen.getByRole("button", { name: "查看 0:17 的原文" }));
      expect(await screen.findByText("我们周五上午九点半发布。")).toBeVisible();
      expect(mocks.seek).toHaveBeenCalledWith(17.321);
      expect(mocks.transcriptList).toHaveBeenCalledWith(expect.objectContaining({ after: { startMs: 17321, id: "" } }));
      fireEvent.click(screen.getByRole("button", { name: "查看全部原文" }));
      await waitFor(() => expect(mocks.transcriptList).toHaveBeenLastCalledWith(expect.objectContaining({ after: null })));
    });

    it("原文在卡片内独立滚动，切换纪要保留位置，点击引用回到来源开头", async () => {
      mocks.minutesGet.mockResolvedValue({ sessionId: "session-one", version: 2, status: "ready",
        content: "## 摘要\n讨论了发布计划。[[t:1000]]" });
      mocks.transcriptList.mockResolvedValue({ segments: [
        { id: "first", startMs: 1000, endMs: 2000, text: "发布计划" },
      ], nextCursor: null });
      openReader();
      const tab = async (name: string) => fireEvent.mouseDown(await screen.findByRole("tab", { name }));
      await tab("转写原文");
      const viewport = screen.getByRole("region", { name: "语音转写" });
      expect(viewport).toContainElement(await screen.findByText("发布计划"));
      expect(viewport).not.toContainElement(screen.getByRole("slider"));
      viewport.scrollTop = 120;
      await tab("会议纪要");
      await tab("转写原文");
      expect(screen.getByRole("region", { name: "语音转写" }).scrollTop).toBe(120);
      await tab("会议纪要");
      fireEvent.click(screen.getByRole("button", { name: "查看 0:01 的原文" }));
      expect(screen.getByRole("region", { name: "语音转写" }).scrollTop).toBe(0);
    });

    it("没有纪要时可生成，原文在音频缺失时仍可阅读和分页", async () => {
      mocks.minutesGet.mockResolvedValue(null);
      mocks.transcriptList.mockResolvedValueOnce({segments: [{ id: "s1", startMs: 61000, endMs: 62000, text: "声音缺失" }], nextCursor: {startMs:61000,id:"s1"}})
        .mockResolvedValue({segments: [{id:"s2", startMs:63000, endMs:66000, text:"补充材料"}], nextCursor:null});
      openReader();
      fireEvent.click(await screen.findByRole("button", { name: "生成纪要" }));
      await waitFor(() => expect(mocks.minutesGenerate).toHaveBeenCalled());
      fireEvent.mouseDown(screen.getByRole("tab", { name: "转写原文" }));
      const unavailable = await screen.findByRole("button", { name: "定位到 1:01" });
      expect(unavailable.tagName).toBe("SPAN");
      expect(unavailable).toHaveAttribute("aria-disabled", "true");
      expect(unavailable).not.toHaveAttribute("disabled");
      expect(unavailable).toHaveTextContent("声音缺失");
      fireEvent.click(unavailable);
      fireEvent.keyDown(unavailable, { key: "Enter" });
      fireEvent.keyDown(unavailable, { key: " " });
      expect(mocks.seek).not.toHaveBeenCalled();
      expect(screen.getByText("声音缺失")).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
      expect(await screen.findByText("补充材料")).toBeVisible();
    });
  });

  async function advancePolling(milliseconds: number) {
    await act(() => vi.advanceTimersByTimeAsync(milliseconds));
    await act(() => vi.advanceTimersByTimeAsync(10));
  }

  function renderPollingPanel(copies = 1, cachedMinutes?: unknown) {
    vi.useFakeTimers();
    const client = createProjectMindQueryClient();
    const target = { scope: "workspace" as const, recordId: 7 };
    if (cachedMinutes !== undefined) {
      client.setQueryData(["voice-minutes", target], cachedMinutes);
      client.setQueryData(["voice-recovery", target], []);
    }
    const panel = (visible = true, recordId = 7, copies = 1) => <QueryClientProvider client={client}>
      {Array.from({ length: copies }, (_, index) => <VoiceRecordPanel key={index} target={{ ...target, recordId }} visible={visible} />)}
    </QueryClientProvider>;
    const view = render(panel(true, 7, copies));
    return { client, target, panel, view, close: () => { view.unmount(); client.clear(); } };
  }

  it.each(["ready", "failed", "empty"])("stops all periodic minutes and recovery reads for ended %s records", async (status) => {
    const minutes = await mocks.minutesGet();
    mocks.minutesGet.mockClear().mockResolvedValue(status === "empty" ? null : { ...minutes, status });
    mocks.recoveryGet.mockResolvedValue(status === "empty" ? [] : [{ id: 3, cursorMs: 6000, startMs: 1000, endMs: 6000, status, error: null }]);
    const polling = renderPollingPanel();
    await advancePolling(10);
    // First ended, and ready/advanced recovery, each require a bounded reread.
    expect(mocks.minutesGet).toHaveBeenCalledTimes(status === "empty" ? 2 : 3);
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    await advancePolling(120_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(status === "empty" ? 2 : 3);
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    polling.close();
  });

  it("polls pending and running minutes every 500ms, then stops at ready", async () => {
    const minutes = await mocks.minutesGet();
    mocks.minutesGet.mockClear().mockResolvedValue({ ...minutes, status: "pending" });
    const polling = renderPollingPanel();
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    mocks.minutesGet.mockResolvedValue({ ...minutes, status: "running", preview: "## 处理中" });
    await advancePolling(500);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    expect(screen.getByText("处理中")).toBeInTheDocument();
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 最新纪要" });
    await advancePolling(500);
    expect(screen.getByText("最新纪要")).toBeInTheDocument();
    const calls = mocks.minutesGet.mock.calls.length;
    await advancePolling(120_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(calls);
    polling.close();
  });

  it("wakes minutes on recovery progress and completion, then stops both reads", async () => {
    const minutes = await mocks.minutesGet();
    const gap = { id: 3, startMs: 0, endMs: 10_000, cursorMs: 0, status: "waiting", error: null };
    mocks.minutesGet.mockClear();
    mocks.recoveryGet.mockResolvedValue([gap]);
    const polling = renderPollingPanel();
    await advancePolling(10);
    for (const status of ["pending", "running"]) {
      const calls = mocks.recoveryGet.mock.calls.length;
      mocks.recoveryGet.mockResolvedValue([{ ...gap, status }]);
      await advancePolling(5000);
      expect(mocks.recoveryGet).toHaveBeenCalledTimes(calls + 1);
      expect(mocks.recoveryGet).toHaveBeenLastCalledWith(polling.target);
    }
    const beforeProgress = mocks.minutesGet.mock.calls.length;
    mocks.minutesGet.mockResolvedValue({ ...minutes, status: "pending" });
    mocks.recoveryGet.mockResolvedValue([{ ...gap, cursorMs: 5000, status: "pending" }]);
    await advancePolling(5000);
    expect(mocks.minutesGet.mock.calls.length).toBeGreaterThan(beforeProgress);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    mocks.minutesGet.mockResolvedValue(minutes);
    await advancePolling(500);
    const beforeCompletion = mocks.minutesGet.mock.calls.length;
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 补转写后的纪要" });
    mocks.recoveryGet.mockResolvedValue([{ ...gap, cursorMs: 10_000, status: "ready" }]);
    await advancePolling(5000);
    expect(mocks.minutesGet.mock.calls.length).toBeGreaterThan(beforeCompletion);
    expect(screen.getByText("补转写后的纪要")).toBeInTheDocument();
    const calls = [mocks.minutesGet.mock.calls.length, mocks.recoveryGet.mock.calls.length];
    await advancePolling(120_000);
    expect([mocks.minutesGet.mock.calls.length, mocks.recoveryGet.mock.calls.length]).toEqual(calls);
    polling.close();
  });

  it("resumes stopped observers after manual generation and failed recovery retry", async () => {
    const minutes = await mocks.minutesGet();
    const gap = { id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "failed", error: "连接超时" };
    mocks.minutesGet.mockClear();
    mocks.recoveryGet.mockResolvedValue([gap]);
    const polling = renderPollingPanel();
    await advancePolling(10);
    await advancePolling(60_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    mocks.minutesGenerate.mockImplementation(async () => {
      mocks.minutesGet.mockResolvedValue({ ...minutes, status: "pending" });
    });
    fireEvent.click(screen.getByRole("button", { name: "生成纪要" }));
    await advancePolling(10);
    expect(mocks.minutesGenerate).toHaveBeenCalledOnce();
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 手动新纪要" });
    await advancePolling(500);
    expect(screen.getByText("手动新纪要")).toBeInTheDocument();
    mocks.recoveryRetry.mockImplementation(async () => {
      mocks.recoveryGet.mockResolvedValue([{ ...gap, status: "pending", error: null }]);
    });
    fireEvent.click(screen.getByRole("button", { name: "重试补转写" }));
    await advancePolling(10);
    expect(mocks.recoveryRetry).toHaveBeenCalledWith(polling.target);
    expect(screen.getByText(/等待补转写/)).toBeInTheDocument();
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 3, content: "## 重试后的纪要" });
    mocks.recoveryGet.mockResolvedValue([{ ...gap, cursorMs: 6000, status: "ready", error: null }]);
    await advancePolling(5000);
    expect(screen.getByText("重试后的纪要")).toBeInTheDocument();
    const calls = [mocks.minutesGet.mock.calls.length, mocks.recoveryGet.mock.calls.length];
    await advancePolling(60_000);
    expect([mocks.minutesGet.mock.calls.length, mocks.recoveryGet.mock.calls.length]).toEqual(calls);
    polling.close();
  });

  it("reads nothing while hidden and refreshes fresh cached terminal data immediately on return", async () => {
    const minutes = await mocks.minutesGet();
    mocks.minutesGet.mockClear();
    const polling = renderPollingPanel();
    await advancePolling(10);
    polling.view.rerender(polling.panel(false));
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 隐藏时完成的纪要" });
    mocks.recoveryGet.mockResolvedValue([{ id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "pending", error: null }]);
    await advancePolling(1000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    expect(mocks.playbackGet).toHaveBeenCalledOnce();
    polling.view.rerender(polling.panel());
    await advancePolling(10);
    expect(screen.getByText("隐藏时完成的纪要")).toBeInTheDocument();
    expect(screen.getByText(/等待补转写/)).toBeInTheDocument();
    // Returning reads once; discovering a new recovery gap also wakes minutes.
    expect(mocks.minutesGet).toHaveBeenCalledTimes(4);
    expect(mocks.recoveryGet).toHaveBeenCalledTimes(2);
    expect(mocks.playbackGet).toHaveBeenCalledTimes(2);
    polling.close();
  });

  it("refreshes a cached target on switching back without waking the previous target", async () => {
    const minutes = await mocks.minutesGet();
    mocks.minutesGet.mockClear();
    const polling = renderPollingPanel();
    await advancePolling(10);
    polling.view.rerender(polling.panel(true, 8));
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenLastCalledWith({ scope: "workspace", recordId: 8 });
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 返回目标的新纪要" });
    mocks.minutesGet.mockClear();
    mocks.recoveryGet.mockClear();
    polling.view.rerender(polling.panel());
    await advancePolling(10);
    expect(screen.getByText("返回目标的新纪要")).toBeInTheDocument();
    expect(mocks.minutesGet).toHaveBeenCalledExactlyOnceWith(polling.target);
    expect(mocks.recoveryGet).toHaveBeenCalledExactlyOnceWith(polling.target);
    await advancePolling(60_000);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    polling.close();
  });

  it("shares in-flight minutes and recovery reads and observes business cache updates", async () => {
    const minutes = await mocks.minutesGet();
    let resolveMinutes!: (snapshot: unknown) => void;
    let resolveRecovery!: (gaps: unknown[]) => void;
    mocks.minutesGet.mockReset().mockImplementation(() => new Promise(resolve => { resolveMinutes = resolve; }));
    mocks.recoveryGet.mockReset().mockImplementation(() => new Promise(resolve => { resolveRecovery = resolve; }));
    const polling = renderPollingPanel(2);
    await advancePolling(10_000);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    await act(async () => { resolveMinutes(minutes); resolveRecovery([]); });
    await advancePolling(10);
    // Finish the bounded first-ended reread as well.
    await act(async () => { resolveMinutes(minutes); resolveRecovery([]); });
    await advancePolling(10);
    await advancePolling(60_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(mocks.recoveryGet).toHaveBeenCalledTimes(2);
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 共享任务的新纪要" });
    act(() => { polling.client.setQueryData(["voice-minutes", polling.target], { ...minutes, status: "pending" }); });
    await advancePolling(500);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    expect(screen.getAllByText("共享任务的新纪要")).toHaveLength(2);
    await advancePolling(60_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    polling.close();
  });

  it.each(["recording", "paused"])("keeps low frequency discovery during %s", async (phase) => {
    mocks.playbackGet.mockResolvedValue({ sessionId: "session-one", phase, chunks: [] });
    const polling = renderPollingPanel();
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    await advancePolling(4000);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    await advancePolling(1000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(mocks.recoveryGet).toHaveBeenCalledTimes(2);
    polling.close();
  });

  it.each([false, true])("rereads minutes and recovery after pre-end reads settle (cached: %s)", async (cached) => {
    const minutes = await mocks.minutesGet();
    const playback = await mocks.playbackGet();
    let resolveMinutes!: (snapshot: unknown) => void;
    let resolveRecovery!: (gaps: unknown[]) => void;
    mocks.minutesGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveMinutes = resolve; }))
      .mockResolvedValue({ ...minutes, status: "pending" });
    mocks.recoveryGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveRecovery = resolve; }))
      .mockResolvedValue([{ id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "pending", error: null }]);
    mocks.playbackGet.mockClear().mockResolvedValue({ ...playback, phase: "recording" });
    const polling = renderPollingPanel(1, cached ? minutes : undefined);
    await advancePolling(10);
    mocks.playbackGet.mockResolvedValue(playback);
    await advancePolling(1000);
    expect(screen.getByText("已保存")).toBeInTheDocument();
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    await act(async () => { resolveMinutes(minutes); resolveRecovery([]); });
    await advancePolling(10);
    // A newly discovered gap also wakes minutes when the old gap cache was present.
    expect(mocks.minutesGet).toHaveBeenCalledTimes(cached ? 3 : 2);
    expect(mocks.recoveryGet).toHaveBeenCalledTimes(2);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    expect(screen.getByText(/等待补转写/)).toBeInTheDocument();
    polling.close();
  });

  it("rereads minutes after a pre-progress ready read settles", async () => {
    const minutes = await mocks.minutesGet();
    let resolveMinutes!: (snapshot: unknown) => void;
    mocks.minutesGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveMinutes = resolve; }))
      .mockResolvedValue({ ...minutes, status: "pending" });
    const gap = { id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "running", error: null };
    mocks.recoveryGet.mockResolvedValue([gap]);
    const polling = renderPollingPanel();
    await advancePolling(10);
    mocks.recoveryGet.mockResolvedValue([{ ...gap, cursorMs: 6000, status: "ready" }]);
    await advancePolling(5000);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    await act(async () => { resolveMinutes(minutes); });
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    polling.close();
  });

  it.each(["unmount", "scope switch"])("discards queued end refreshes after %s", async (action) => {
    const minutes = await mocks.minutesGet();
    const playback = await mocks.playbackGet();
    let resolveMinutes!: (snapshot: unknown) => void;
    let resolveRecovery!: (gaps: unknown[]) => void;
    mocks.minutesGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveMinutes = resolve; })).mockResolvedValue(minutes);
    mocks.recoveryGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveRecovery = resolve; })).mockResolvedValue([]);
    mocks.playbackGet.mockClear().mockResolvedValue({ ...playback, phase: "paused" });
    const polling = renderPollingPanel();
    await advancePolling(10);
    mocks.playbackGet.mockResolvedValue(playback);
    await advancePolling(1000);
    if (action === "unmount") polling.view.unmount();
    else polling.view.rerender(<QueryClientProvider client={polling.client}><VoiceRecordPanel target={{ scope: "project", projectId: 1, recordId: 7 }} /></QueryClientProvider>);
    await advancePolling(10);
    await act(async () => { resolveMinutes(minutes); resolveRecovery([]); });
    await advancePolling(10);
    expect(mocks.minutesGet.mock.calls.filter(([target]) => target.scope === "workspace")).toHaveLength(1);
    expect(mocks.recoveryGet.mock.calls.filter(([target]) => target.scope === "workspace")).toHaveLength(1);
    if (action === "scope switch") {
      expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
      expect(mocks.recoveryGet).toHaveBeenCalledTimes(2);
    }
    polling.close();
  });

  it.each(["unmount", "scope switch"])("discards queued recovery progress refreshes after %s", async (action) => {
    const minutes = await mocks.minutesGet();
    let resolveMinutes!: (snapshot: unknown) => void;
    mocks.minutesGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveMinutes = resolve; })).mockResolvedValue(minutes);
    const gap = { id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "running", error: null };
    mocks.recoveryGet.mockResolvedValue([gap]);
    const polling = renderPollingPanel();
    await advancePolling(10);
    mocks.recoveryGet.mockResolvedValue([{ ...gap, cursorMs: 6000, status: "ready" }]);
    await advancePolling(5000);
    if (action === "unmount") polling.view.unmount();
    else polling.view.rerender(<QueryClientProvider client={polling.client}><VoiceRecordPanel target={{ scope: "project", projectId: 1, recordId: 7 }} /></QueryClientProvider>);
    await advancePolling(10);
    await act(async () => { resolveMinutes(minutes); });
    await advancePolling(10);
    expect(mocks.minutesGet.mock.calls.filter(([target]) => target.scope === "workspace")).toHaveLength(1);
    // The new scope independently observes a first completed recovery snapshot.
    if (action === "scope switch") expect(mocks.minutesGet.mock.calls.filter(([target]) => target.scope === "project")).toHaveLength(3);
    polling.close();
  });

  it.each(["ready", "empty"])("observes manual generation after the initial deferred %s read settles", async (initial) => {
    const minutes = await mocks.minutesGet();
    let resolveOld!: (snapshot: unknown) => void;
    mocks.minutesGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValue({ ...minutes, status: "pending" });
    const polling = renderPollingPanel();
    await advancePolling(10);
    const generate = screen.getByRole("button", { name: "生成纪要" });
    expect(generate).toBeEnabled();
    fireEvent.click(generate);
    await advancePolling(10);
    expect(mocks.minutesGenerate).toHaveBeenCalledOnce();
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    await act(async () => { resolveOld(initial === "ready" ? minutes : null); });
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 手动任务完成" });
    await advancePolling(500);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    expect(screen.getByText("手动任务完成")).toBeInTheDocument();
    await advancePolling(60_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    polling.close();
  });

  it.each(["generate", "retry"])("keeps cached %s refresh singleflight until the old native read settles", async (action) => {
    const minutes = await mocks.minutesGet();
    const gap = { id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "failed", error: "连接超时" };
    const api = action === "generate" ? mocks.minutesGet : mocks.recoveryGet;
    let resolveOld!: (snapshot: unknown) => void;
    api.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValue(action === "generate" ? { ...minutes, status: "pending" } : [{ ...gap, status: "pending", error: null }]);
    const polling = renderPollingPanel(1, minutes);
    if (action === "retry") {
      act(() => { polling.client.setQueryData(["voice-recovery", polling.target], [gap]); });
    }
    await advancePolling(10);
    fireEvent.click(screen.getByRole("button", { name: action === "generate" ? "生成纪要" : "重试补转写" }));
    await advancePolling(10);
    expect(action === "generate" ? mocks.minutesGenerate : mocks.recoveryRetry).toHaveBeenCalledOnce();
    // No second native request may start while the first one is unresolved.
    expect(api).toHaveBeenCalledOnce();
    await act(async () => { resolveOld(action === "generate" ? minutes : [gap]); });
    await advancePolling(10);
    expect(api).toHaveBeenCalledTimes(2);
    expect(screen.getByText(action === "generate" ? "正在生成纪要…" : /等待补转写/)).toBeInTheDocument();
    api.mockResolvedValue(action === "generate" ? minutes : [{ ...gap, cursorMs: 6000, status: "ready", error: null }]);
    await advancePolling(action === "generate" ? 500 : 5000);
    expect(api).toHaveBeenCalledTimes(3);
    await advancePolling(60_000);
    expect(api).toHaveBeenCalledTimes(3);
    polling.close();
  });

  it.each([
    ["generate", "unmount"], ["generate", "scope switch"],
    ["retry", "unmount"], ["retry", "scope switch"],
  ])("discards the queued manual %s read after %s", async (action, teardown) => {
    const minutes = await mocks.minutesGet();
    const gap = { id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "failed", error: "连接超时" };
    const api = action === "generate" ? mocks.minutesGet : mocks.recoveryGet;
    const key = action === "generate" ? "voice-minutes" : "voice-recovery";
    let resolveOld!: (snapshot: unknown) => void;
    api.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValue(action === "generate" ? minutes : []);
    const polling = renderPollingPanel(1, minutes);
    if (action === "retry") {
      act(() => { polling.client.setQueryData(["voice-recovery", polling.target], [gap]); });
    }
    await advancePolling(10);
    fireEvent.click(screen.getByRole("button", { name: action === "generate" ? "生成纪要" : "重试补转写" }));
    await advancePolling(10);
    expect(api).toHaveBeenCalledOnce();
    if (teardown === "unmount") polling.view.unmount();
    else polling.view.rerender(<QueryClientProvider client={polling.client}><VoiceRecordPanel target={{ scope: "project", projectId: 1, recordId: 7 }} /></QueryClientProvider>);
    await advancePolling(10);
    await act(async () => { resolveOld(action === "generate" ? minutes : [gap]); });
    await advancePolling(10);
    expect(api.mock.calls.filter(([target]) => target.scope === "workspace")).toHaveLength(1);
    expect(polling.client.getQueryState([key, polling.target])?.isInvalidated).toBe(false);
    polling.close();
  });

  it.each(["ready", "empty"])("retains the end refresh across hiding and showing before the old %s read settles", async (oldStatus) => {
    const minutes = await mocks.minutesGet();
    const playback = await mocks.playbackGet();
    let resolveOld!: (snapshot: unknown) => void;
    mocks.minutesGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValue({ ...minutes, status: "pending" });
    mocks.playbackGet.mockClear().mockResolvedValue({ ...playback, phase: "recording" });
    const polling = renderPollingPanel();
    await advancePolling(10);
    mocks.playbackGet.mockResolvedValue(playback);
    await advancePolling(1000);
    polling.view.rerender(polling.panel(false));
    await advancePolling(1000);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    polling.view.rerender(polling.panel());
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    await act(async () => { resolveOld(oldStatus === "ready" ? minutes : null); });
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    mocks.minutesGet.mockResolvedValue(minutes);
    await advancePolling(500);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    await advancePolling(60_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    polling.close();
  });

  it.each(["minutes first", "recovery first"])("rereads minutes after the first completed recovery snapshot (%s)", async (order) => {
    const minutes = await mocks.minutesGet();
    let resolveMinutes!: (snapshot: unknown) => void;
    let resolveRecovery!: (gaps: unknown[]) => void;
    mocks.minutesGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveMinutes = resolve; }))
      .mockResolvedValue({ ...minutes, status: "pending" });
    mocks.recoveryGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveRecovery = resolve; }));
    const polling = renderPollingPanel();
    await advancePolling(10);
    const gaps = [{ id: 3, startMs: 0, endMs: 6000, cursorMs: 6000, status: "ready", error: null }];
    if (order === "minutes first") await act(async () => { resolveMinutes(minutes); });
    await act(async () => { resolveRecovery(gaps); });
    await advancePolling(10);
    if (order === "recovery first") {
      expect(mocks.minutesGet).toHaveBeenCalledOnce();
      await act(async () => { resolveMinutes(minutes); });
      await advancePolling(10);
    }
    expect(mocks.minutesGet).toHaveBeenCalledTimes(order === "minutes first" ? 3 : 2);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 首次恢复后的纪要" });
    await advancePolling(500);
    expect(screen.getByText("首次恢复后的纪要")).toBeInTheDocument();
    expect(mocks.minutesGet).toHaveBeenCalledTimes(order === "minutes first" ? 4 : 3);
    polling.view.rerender(polling.panel());
    await advancePolling(60_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(order === "minutes first" ? 4 : 3);
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    polling.close();
  });

  it("retains recovery progress intent across hiding before the old minutes read settles", async () => {
    const minutes = await mocks.minutesGet();
    let resolveOld!: (snapshot: unknown) => void;
    mocks.minutesGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValue({ ...minutes, status: "pending" });
    const gap = { id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "running", error: null };
    mocks.recoveryGet.mockResolvedValue([gap]);
    const polling = renderPollingPanel();
    await advancePolling(10);
    mocks.recoveryGet.mockResolvedValue([{ ...gap, cursorMs: 6000, status: "ready" }]);
    await advancePolling(5000);
    polling.view.rerender(polling.panel(false));
    await advancePolling(1000);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    polling.view.rerender(polling.panel());
    await advancePolling(10);
    await act(async () => { resolveOld(minutes); });
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    polling.close();
  });

  it.each(["generate", "retry"])("queues manual %s completion while hidden and drains on resume", async (action) => {
    const minutes = await mocks.minutesGet();
    const gap = { id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "failed", error: "连接超时" };
    const mutation = action === "generate" ? mocks.minutesGenerate : mocks.recoveryRetry;
    const read = action === "generate" ? mocks.minutesGet : mocks.recoveryGet;
    let finishMutation!: () => void;
    mutation.mockImplementationOnce(() => new Promise<void>(resolve => { finishMutation = resolve; }));
    mocks.recoveryGet.mockResolvedValue([gap]);
    const polling = renderPollingPanel();
    await advancePolling(10);
    read.mockClear();
    fireEvent.click(screen.getByRole("button", { name: action === "generate" ? "生成纪要" : "重试补转写" }));
    await advancePolling(10);
    polling.view.rerender(polling.panel(false));
    await act(async () => { finishMutation(); });
    await advancePolling(10);
    expect(read).not.toHaveBeenCalled();
    read.mockResolvedValue(action === "generate" ? { ...minutes, status: "pending" } : [{ ...gap, status: "pending", error: null }]);
    polling.view.rerender(polling.panel());
    await advancePolling(10);
    // Resume's automatic read and the retained intent coalesce into one read.
    expect(read).toHaveBeenCalledOnce();
    expect(screen.getByText(action === "generate" ? "正在生成纪要…" : /等待补转写/)).toBeInTheDocument();
    polling.close();
  });

  it("rereads old ready minutes when the first deferred playback observes an ended session", async () => {
    const minutes = await mocks.minutesGet();
    const playback = await mocks.playbackGet();
    let resolvePlayback!: (snapshot: unknown) => void;
    mocks.minutesGet.mockClear();
    mocks.playbackGet.mockReset().mockImplementationOnce(() => new Promise(resolve => { resolvePlayback = resolve; }));
    const polling = renderPollingPanel();
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledOnce();
    mocks.minutesGet.mockResolvedValue({ ...minutes, status: "pending" });
    // voice_end has enqueued final minutes before this first manifest returns.
    await act(async () => { resolvePlayback(playback); });
    await advancePolling(10);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(2);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    mocks.minutesGet.mockResolvedValue({ ...minutes, version: 2, content: "## 首开收尾纪要" });
    await advancePolling(500);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    expect(screen.getByText("首开收尾纪要")).toBeInTheDocument();
    polling.view.rerender(polling.panel());
    await advancePolling(60_000);
    expect(mocks.minutesGet).toHaveBeenCalledTimes(3);
    expect(mocks.recoveryGet).toHaveBeenCalledOnce();
    polling.close();
  });

  it("keeps first-ended and completed-recovery intents dormant while hidden under StrictMode", async () => {
    const minutes = await mocks.minutesGet();
    const playback = await mocks.playbackGet();
    mocks.minutesGet.mockClear().mockResolvedValue({ ...minutes, status: "pending" });
    mocks.playbackGet.mockClear();
    const client = createProjectMindQueryClient();
    const target = { scope: "workspace" as const, recordId: 7 };
    client.setQueryData(["voice-playback", target], playback);
    client.setQueryData(["voice-minutes", target], minutes);
    client.setQueryData(["voice-recovery", target], [{ id: 3, startMs: 0, endMs: 6000, cursorMs: 6000, status: "ready", error: null }]);
    vi.useFakeTimers();
    const panel = (visible: boolean) => <StrictMode><QueryClientProvider client={client}><VoiceRecordPanel target={target} visible={visible} /></QueryClientProvider></StrictMode>;
    const view = render(panel(false));
    await advancePolling(10_000);
    expect(mocks.minutesGet).not.toHaveBeenCalled();
    expect(mocks.recoveryGet).not.toHaveBeenCalled();
    expect(mocks.playbackGet).not.toHaveBeenCalled();
    view.rerender(panel(true));
    await advancePolling(10);
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    view.unmount();
    client.clear();
  });

  it.each(["generate", "retry"])("drops manual %s completion from a departed scope while hidden", async (action) => {
    const minutes = await mocks.minutesGet();
    const gap = { id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "failed", error: "连接超时" };
    const mutation = action === "generate" ? mocks.minutesGenerate : mocks.recoveryRetry;
    const read = action === "generate" ? mocks.minutesGet : mocks.recoveryGet;
    let finishMutation!: () => void;
    mutation.mockImplementationOnce(() => new Promise<void>(resolve => { finishMutation = resolve; }));
    mocks.recoveryGet.mockResolvedValue([gap]);
    const polling = renderPollingPanel();
    await advancePolling(10);
    fireEvent.click(screen.getByRole("button", { name: action === "generate" ? "生成纪要" : "重试补转写" }));
    await advancePolling(10);
    polling.view.rerender(polling.panel(false));
    polling.view.rerender(<QueryClientProvider client={polling.client}><VoiceRecordPanel target={{ scope: "project", projectId: 1, recordId: 7 }} /></QueryClientProvider>);
    await advancePolling(10);
    read.mockClear();
    await act(async () => { finishMutation(); });
    await advancePolling(10);
    expect(read).not.toHaveBeenCalled();
    polling.close();
  });

  it("keeps the same playing transport and speed when another saved chunk arrives", async () => {
    const client = new QueryClient();
    const target = { scope: "workspace" as const, recordId: 7 };
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={target} /></QueryClientProvider>);
    const play = await screen.findByRole("button", { name: "播放录音" });
    await waitFor(() => expect(play).toBeEnabled());
    fireEvent.change(screen.getByRole("combobox", { name: "播放倍速" }), { target: { value: "1.5" } });
    fireEvent.click(play);
    await screen.findByRole("button", { name: "暂停录音" });
    const seeks = mocks.seek.mock.calls.length;
    await act(async () => {
      const snapshot = await mocks.playbackGet();
      client.setQueryData(["voice-playback", target], { ...snapshot, chunks: [...snapshot.chunks,
        { source: "microphone", epoch: 1, startMs: 60_000, durationMs: 60_000, path: "/voice/next.wav" }] });
    });
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
    expect(mocks.created).toHaveBeenCalledOnce();
    expect(mocks.disposed).not.toHaveBeenCalled();
    expect(mocks.seek).toHaveBeenCalledTimes(seeks);
    expect(screen.getByRole("button", { name: "暂停录音" })).toBeEnabled();
    expect(screen.getByRole("combobox", { name: "播放倍速" })).toHaveValue("1.5");
    view.unmount();
  });

  it("updates playback frames without reading the saved Transcript again", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    const readText = vi.fn(() => "稳定转写");
    mocks.transcriptList.mockResolvedValue({ segments: [{ id: "a", startMs: 0, endMs: 1000, get text() { return readText(); }, language: "zh" }], nextCursor: null });
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "转写" }));
    await screen.findByRole("button", { name: /稳定转写/ });
    fireEvent.click(screen.getByRole("button", { name: "播放录音" }));
    await screen.findByRole("button", { name: "暂停录音" });
    readText.mockClear();
    for (let index = 1; index <= 20; index++) {
      mocks.position = index / 10;
      act(() => {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(callback => callback(index * 16));
      });
    }
    expect(screen.getByLabelText("录音进度")).toHaveValue("2000");
    expect(readText).not.toHaveBeenCalled();
    view.unmount();
  });

  it("indexes speaker overlaps once for a transcript page rather than comparing every pair", async () => {
    const readStart = vi.fn();
    mocks.diarizationGet.mockResolvedValue({ sessionId: "session-one", revision: 1, status: "ready", error: null,
      speakers: [{ id: 1, name: "小明", contactId: null, association: null, voiceprintReady: false }],
      turns: Array.from({ length: 400 }, (_, index) => ({ get startMs() { readStart(); return index * 1000; }, endMs: index * 1000 + 800, speakerId: 1 })) });
    mocks.transcriptList.mockResolvedValue({ segments: Array.from({ length: 100 }, (_, index) => ({ id: String(index), startMs: index * 1000, endMs: index * 1000 + 900, text: `句子${index}`, language: "zh" })), nextCursor: null });
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    await screen.findByRole("textbox", { name: "说话人1的名称" });
    readStart.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "转写" }));
    await screen.findByRole("button", { name: /句子99/ });
    expect(readStart.mock.calls.length).toBeLessThan(8000);
    view.unmount();
  });

  it("shares slow playback polling across consumers without overlapping API requests", async () => {
    vi.useFakeTimers();
    let resolve!: (snapshot: unknown) => void;
    const snapshot = await mocks.playbackGet();
    mocks.playbackGet.mockReset().mockImplementation(() => new Promise(done => { resolve = done; }));
    const client = new QueryClient();
    const target = { scope: "workspace" as const, recordId: 7 };
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={target} /><VoiceRecordPanel target={target} /></QueryClientProvider>);
    await act(() => vi.advanceTimersByTimeAsync(3500));
    expect(mocks.playbackGet).toHaveBeenCalledOnce();
    resolve({ ...snapshot, phase: "recording", chunks: [] });
    await act(() => vi.advanceTimersByTimeAsync(1010));
    expect(mocks.playbackGet).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(mocks.playbackGet).toHaveBeenCalledTimes(2);
    view.unmount();
    client.clear();
  });

  it("connects each transcript disclosure to its own panel and exposes readable seek time", async () => {
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /><VoiceRecordPanel target={{ scope: "workspace", recordId: 8 }} /></QueryClientProvider>);
    await screen.findAllByRole("button", { name: "播放录音" });
    const progress = screen.getAllByRole("slider", { name: "录音进度" })[0];
    expect(progress).toHaveAttribute("aria-valuetext", "0:00 / 1:00");
    fireEvent.change(progress, { target: { value: "30000" } });
    expect(progress).toHaveAttribute("aria-valuetext", "0:30 / 1:00");
    expect(progress.style.getPropertyValue("--range-progress")).toBe("50%");
    const toggles = screen.getAllByRole("button", { name: "转写" });
    expect(toggles[0].getAttribute("aria-controls")).not.toBe(toggles[1].getAttribute("aria-controls"));
    fireEvent.click(toggles[0]);
    const panel = screen.getByRole("region", { name: "语音转写" });
    expect(toggles[0]).toHaveAttribute("aria-expanded", "true");
    expect(panel.id).toBe(toggles[0].getAttribute("aria-controls"));
    fireEvent.click(toggles[0]);
    expect(screen.queryByRole("region", { name: "语音转写" })).not.toBeInTheDocument();
    view.unmount();
    client.clear();
  });

  it("shows a failed playback manifest explicitly and lets the user retry", async () => {
    const saved = await mocks.playbackGet();
    mocks.playbackGet.mockRejectedValue(new Error("录音清单不可用"));
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    expect(await screen.findByRole("alert")).toHaveTextContent("录音清单不可用");
    mocks.playbackGet.mockResolvedValue(saved);
    fireEvent.click(screen.getByRole("button", { name: "重新读取录音" }));
    await screen.findByRole("button", { name: "播放录音" });
    view.unmount();
  });

  it("aborts an in-flight audio load when the player panel closes", async () => {
    let resolve!: () => void;
    mocks.load.mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }));
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledOnce());
    const signal = mocks.load.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
    expect(mocks.disposed).toHaveBeenCalledOnce();
    await act(async () => { resolve(); });
  });

  it("shows persisted local transcription failure beside the saved transcript", async () => {
    mocks.playbackGet.mockResolvedValue({ sessionId: "session-one", phase: "ended", chunks: [], recognitionError: "local inference failed" });
    render(<QueryClientProvider client={new QueryClient()}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "转写" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("本次录音的转写曾中断，可能缺少部分内容。local inference failed");
    expect(await screen.findByText("暂无转写。")).toBeInTheDocument();
  });

  it("labels overlapping speakers and preserves drafts after a rename conflict", async () => {
    const snapshot = { sessionId: "session-one", revision: 1, status: "ready", error: null,
      speakers: [{ id: 1, name: "说话人1", contactId: null, association: null, voiceprintReady: false }, { id: 2, name: "说话人2", contactId: null, association: null, voiceprintReady: false }],
      turns: [{ startMs: 0, endMs: 800, speakerId: 1 }, { startMs: 500, endMs: 1000, speakerId: 2 }] };
    mocks.diarizationGet.mockResolvedValue(snapshot);
    mocks.speakerRename.mockRejectedValue(new Error("版本冲突"));
    mocks.transcriptList.mockResolvedValue({ segments: [
      { id: "a", startMs: 0, endMs: 1000, text: "原始转写", language: "zh" },
      { id: "b", startMs: 1000, endMs: 2000, text: "没有重叠", language: "zh" }], nextCursor: null });
    render(<QueryClientProvider client={new QueryClient()}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    const input = await screen.findByRole("textbox", { name: "说话人1的名称" });
    fireEvent.change(input, { target: { value: " 小明 " } });
    mocks.diarizationGet.mockResolvedValue({ ...snapshot, revision: 2 });
    fireEvent.click(screen.getByRole("button", { name: "保存说话人1" }));
    expect(await screen.findByText("版本冲突")).toBeInTheDocument();
    expect(input).toHaveValue(" 小明 ");
    await waitFor(() => expect(mocks.diarizationGet).toHaveBeenCalledTimes(2));
    mocks.speakerRename.mockResolvedValue({ ...snapshot, revision: 3, speakers: [{ id: 1, name: "小明", contactId: null, association: null, voiceprintReady: false }, snapshot.speakers[1]] });
    fireEvent.click(screen.getByRole("button", { name: "保存说话人1" }));
    await waitFor(() => expect(mocks.speakerRename).toHaveBeenLastCalledWith({ target: { scope: "workspace", recordId: 7 }, speakerId: 1, name: "小明", expectedRevision: 2 }));
    fireEvent.click(screen.getByRole("button", { name: "转写" }));
    expect(await screen.findByText("小明、说话人2")).toBeInTheDocument();
    expect(screen.getByText("未确定")).toBeInTheDocument();
    expect(screen.getByText("原始转写")).toBeInTheDocument();
  });

  it("shows missing model guidance and retries a failed run when models are ready", async () => {
    const snapshot = { sessionId: "session-one", revision: 1, status: "failed", error: "推理失败", speakers: [], turns: [] };
    mocks.diarizationGet.mockResolvedValue(snapshot);
    const client = new QueryClient();
    render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    expect(await screen.findByText(/请前往设置/)).toBeInTheDocument();
    expect(screen.getByText("推理失败")).toBeInTheDocument();
    expect(screen.queryByText(/等待本地区分/)).not.toBeInTheDocument();
    await act(async () => { client.setQueryData(["voice-diarization-model"], { ready: true }); });
    mocks.diarizationStart.mockResolvedValue({ ...snapshot, status: "pending", error: null });
    fireEvent.click(await screen.findByRole("button", { name: "重试说话人区分" }));
    expect(await screen.findByText("等待本地区分说话人（本地转写优先）")).toBeInTheDocument();
    expect(mocks.diarizationStart).toHaveBeenCalledWith({ scope: "workspace", recordId: 7 });
  });

  it("polls a running job to an empty ready result and then stops", async () => {
    vi.useFakeTimers();
    const snapshot = { sessionId: "session-one", revision: 1, status: "running", error: null, speakers: [], turns: [] };
    mocks.diarizationGet.mockResolvedValue(snapshot);
    render(<QueryClientProvider client={new QueryClient()}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByText("正在本地区分说话人…")).toBeInTheDocument();
    mocks.diarizationGet.mockResolvedValue({ ...snapshot, status: "ready", revision: 2 });
    await act(() => vi.advanceTimersByTimeAsync(1010));
    expect(screen.getByText("未检测到说话人")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(mocks.diarizationGet).toHaveBeenCalledTimes(2);
  });

  it("confirms an automatic contact match and preserves selection across CAS failure", async () => {
    const snapshot = { sessionId: "session-one", revision: 1, status: "ready", error: null,
      speakers: [{ id: 1, name: "小明", contactId: 9, association: "automatic", voiceprintReady: false }], turns: [] };
    mocks.diarizationGet.mockResolvedValue(snapshot);
    mocks.speakerLinkContact.mockRejectedValue(new Error("关联版本冲突"));
    mocks.contactSearch.mockResolvedValue([{ id: 10, name: "小红", email: "", role: "", department: "", employeeId: "" }]);
    render(<QueryClientProvider client={new QueryClient()}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    expect(await screen.findByText("自动匹配联系人：小明")).toBeInTheDocument();
    expect(screen.getByText("声音样本不足，仅关联本次记录")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "选择联系人" }));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索已有联系人" }), { target: { value: "红" } });
    fireEvent.click(await screen.findByRole("option", { name: /小红/ }));
    mocks.diarizationGet.mockResolvedValue({ ...snapshot, revision: 2 });
    fireEvent.click(screen.getByRole("button", { name: "确认关联本次记录" }));
    expect(await screen.findByText("关联版本冲突")).toBeInTheDocument();
    await waitFor(() => expect(mocks.diarizationGet).toHaveBeenCalledTimes(2));
    mocks.speakerLinkContact.mockResolvedValue({ ...snapshot, revision: 3, speakers: [{ ...snapshot.speakers[0], name: "小红", contactId: 10, association: "confirmed" }] });
    fireEvent.click(screen.getByRole("button", { name: "确认关联本次记录" }));
    await waitFor(() => expect(mocks.speakerLinkContact).toHaveBeenLastCalledWith({ target: { scope: "workspace", recordId: 7 }, speakerId: 1, contactId: 10, expectedRevision: 2 }));
    expect(await screen.findByText("已关联联系人：小红")).toBeInTheDocument();
  });

  it("requires confirmation to remember a matched voice and supports unlinking", async () => {
    const snapshot = { sessionId: "session-one", revision: 1, status: "ready", error: null,
      speakers: [{ id: 1, name: "小明", contactId: 9, association: "automatic", voiceprintReady: true }], turns: [] };
    mocks.diarizationGet.mockResolvedValue(snapshot);
    mocks.speakerLinkContact.mockResolvedValue({ ...snapshot, revision: 2, speakers: [{ ...snapshot.speakers[0], association: "confirmed" }] });
    render(<QueryClientProvider client={new QueryClient()}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    const confirm = await screen.findByRole("button", { name: "确认并记住声音" });
    expect(mocks.speakerLinkContact).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(await screen.findByText("已关联联系人：小明")).toBeInTheDocument();
    mocks.speakerLinkContact.mockResolvedValue({ ...snapshot, revision: 3, speakers: [{ ...snapshot.speakers[0], name: "说话人 1", contactId: null, association: null }] });
    fireEvent.click(screen.getByRole("button", { name: "解除联系人关联" }));
    await waitFor(() => expect(mocks.speakerLinkContact).toHaveBeenLastCalledWith({ target: { scope: "workspace", recordId: 7 }, speakerId: 1, contactId: null, expectedRevision: 2 }));
    await waitFor(() => expect(screen.queryByText("已关联联系人：小明")).not.toBeInTheDocument());
  });

  it("shows contact search failures and retries without treating them as empty results", async () => {
    mocks.diarizationGet.mockResolvedValue({ sessionId: "session-one", revision: 1, status: "ready", error: null,
      speakers: [{ id: 1, name: "说话人 1", contactId: null, association: null, voiceprintReady: true }], turns: [] });
    mocks.contactSearch.mockRejectedValue(new Error("搜索不可用"));
    render(<QueryClientProvider client={new QueryClient()}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "选择联系人" }));
    expect(await screen.findByText(/联系人加载失败：Error: 搜索不可用/)).toBeInTheDocument();
    expect(screen.queryByText("没有匹配的联系人。")).not.toBeInTheDocument();
    mocks.contactSearch.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "重试搜索联系人" }));
    expect(await screen.findByText("没有匹配的联系人。")).toBeInTheDocument();
  });

  it("incrementally refreshes an expanded recording without reloading earlier transcript pages", async () => {
    const saved = await mocks.playbackGet();
    mocks.playbackGet.mockResolvedValue({ ...saved, phase: "recording", chunks: [] });
    const first = { id: "first", startMs: 0, endMs: 500, text: "录制中的转写", language: "zh" };
    const next = { id: "next", startMs: 600, endMs: 1050, text: "新一句已落库", language: "zh" };
    mocks.transcriptList.mockImplementation(async ({ after }) => ({ segments: after?.id === "next" ? [] : after ? [next] : [first], nextCursor: null }));
    const { view, client } = renderPollingPanel();
    await advancePolling(10);
    fireEvent.click(screen.getByRole("button", { name: "转写" }));
    await advancePolling(10);
    expect(screen.getByText("录制中的转写")).toBeInTheDocument();
    await advancePolling(1100);
    expect(screen.getByText("新一句已落库")).toBeInTheDocument();
    expect(screen.getByText("录制中的转写")).toBeInTheDocument();
    expect(mocks.transcriptList).toHaveBeenCalledWith(expect.objectContaining({ after: { startMs: 0, id: "first" } }));
    expect(mocks.transcriptList.mock.calls.filter(([input]) => input.after === null)).toHaveLength(1);
    view.unmount(); client.clear();
  });

  it("keeps live transcript pages bounded and pauses incremental reads while hidden", async () => {
    mocks.playbackGet.mockResolvedValue({ sessionId: "session-one", phase: "recording", chunks: [] });
    const segment = (id: number) => ({ id: String(id), startMs: id * 1000, endMs: id * 1000 + 500, text: `语句${id}`, language: "zh" });
    mocks.transcriptList.mockImplementation(async ({ after }) => ({
      segments: !after ? Array.from({ length: 99 }, (_, id) => segment(id)) : after.id === "98" ? [segment(99), segment(100)] : [], nextCursor: null,
    }));
    const polling = renderPollingPanel();
    await advancePolling(10);
    fireEvent.click(screen.getByRole("button", { name: "转写" }));
    await advancePolling(1100);
    expect(screen.getByText("语句100")).toBeInTheDocument();
    const data = polling.client.getQueryData<any>(["voice-transcript", polling.target]);
    expect(data.pages.map((page: any) => page.segments.length)).toEqual([100, 1]);
    expect(data.pageParams).toEqual([null, { startMs: 99000, id: "99" }]);
    polling.view.rerender(polling.panel(false));
    const calls = mocks.transcriptList.mock.calls.length;
    await advancePolling(10000);
    expect(mocks.transcriptList).toHaveBeenCalledTimes(calls);
    polling.close();
  });

  it.each(["recording", "paused"])("refreshes a visible %s recording after another window ends it, then stops polling", async (phase) => {
    vi.useFakeTimers();
    const saved = await mocks.playbackGet();
    mocks.playbackGet.mockClear().mockResolvedValue({ ...saved, phase, chunks: [] });
    mocks.transcriptList.mockImplementation(async ({ after }) => ({ segments: after ? [] : [{ id: "first", startMs: 0, endMs: 500, text: "录制中的转写", language: "zh" }], nextCursor: null }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} />
    </QueryClientProvider>);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByText("录制尚未结束")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "播放录音" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "转写" }));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByText("录制中的转写")).toBeInTheDocument();

    // The resident panel receives no local action or query invalidation from the caption window.
    mocks.playbackGet.mockResolvedValue(saved);
    mocks.minutesGet.mockResolvedValue({ sessionId: "session-one", version: 2, content: "## 自动收尾纪要", status: "pending", error: null });
    mocks.recoveryGet.mockResolvedValue([{ id: 3, startMs: 0, endMs: 6000, cursorMs: 0, status: "pending", error: null }]);
    mocks.transcriptList.mockResolvedValue({ segments: [{ id: "final", startMs: 0, endMs: 60000, text: "结束后保存的最终转写", language: "zh" }], nextCursor: null });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByText("已保存")).toBeInTheDocument();
    expect(screen.getByText("正在生成纪要…")).toBeInTheDocument();
    expect(screen.getByText(/等待补转写/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "播放录音" })).toBeEnabled();
    expect(screen.getByText("结束后保存的最终转写")).toBeInTheDocument();
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(mocks.playbackGet).toHaveBeenCalledTimes(2);
    const transcriptCalls = mocks.transcriptList.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(mocks.playbackGet).toHaveBeenCalledTimes(2);
    expect(mocks.transcriptList).toHaveBeenCalledTimes(transcriptCalls);
    fireEvent.click(screen.getByRole("button", { name: "播放录音" }));
    expect(mocks.play).toHaveBeenCalledOnce();
    view.unmount();
    queryClient.clear();
  });

  it("does not poll an active recording while its resident panel is hidden", async () => {
    vi.useFakeTimers();
    mocks.playbackGet.mockResolvedValue({ sessionId: "session-one", phase: "recording", chunks: [] });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const panel = (visible: boolean) => <QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} visible={visible} />
    </QueryClientProvider>;
    const view = render(panel(true));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(mocks.playbackGet).toHaveBeenCalledOnce();
    view.rerender(panel(false));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(mocks.playbackGet).toHaveBeenCalledOnce();
    view.rerender(panel(true));
    await act(() => vi.advanceTimersByTimeAsync(1_010));
    expect(mocks.playbackGet.mock.calls.length).toBeGreaterThan(1);
    view.unmount();
    queryClient.clear();
  });

  it("shows one combined transport with seeking and playback speed", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("region", { name: "录音播放" })).toBeInTheDocument();
    expect(screen.getByLabelText("录音进度")).toHaveAttribute("max", "60000");
    expect(screen.getByRole("combobox", { name: "播放倍速" })).toHaveValue("1");
    expect(screen.queryByText("麦克风")).not.toBeInTheDocument();
    expect(screen.queryByText("系统声音")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "播放录音" }));
    expect(mocks.play).toHaveBeenCalledTimes(1);
    expect(mocks.playbackGet).toHaveBeenCalledWith({ scope: "workspace", recordId: 7 });
    view.unmount();
  });

  it("source navigation waits for audio readiness, seeks milliseconds, and never autoplays", async () => {
    let loaded!: () => void;
    mocks.load.mockImplementationOnce(() => new Promise<void>(resolve => { loaded = resolve; }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} sourceTimeMs={1250} sourceNavigationKey="source-one" />
    </QueryClientProvider>);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));
    expect(mocks.seek).not.toHaveBeenCalled();
    loaded();
    await waitFor(() => expect(mocks.seek).toHaveBeenCalledWith(1.25));
    expect(mocks.pause.mock.invocationCallOrder[0]).toBeLessThan(mocks.seek.mock.invocationCallOrder[0]);
    expect(mocks.play).not.toHaveBeenCalled();
    expect(screen.getByLabelText("录音进度")).toHaveValue("1250");
    view.unmount();
  });

  it("source navigation defers hidden resident changes and seeks a second timestamp when visible", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const panel = (visible: boolean, time: number) => <QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} visible={visible} sourceTimeMs={time} sourceNavigationKey={`source-${time}`} />
    </QueryClientProvider>;
    const view = render(panel(true, 5000));
    await waitFor(() => expect(mocks.seek).toHaveBeenCalledWith(5));
    const calls = mocks.seek.mock.calls.length;
    view.rerender(panel(false, 11000));
    expect(mocks.seek).toHaveBeenCalledTimes(calls);
    view.rerender(panel(true, 11000));
    await waitFor(() => expect(mocks.seek).toHaveBeenLastCalledWith(11));
    expect(mocks.play).not.toHaveBeenCalled();
    view.unmount();
  });

  it("source navigation reports an unavailable timestamp without silently clamping it", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} sourceTimeMs={90000} />
    </QueryClientProvider>);
    expect(await screen.findByRole("status")).toHaveTextContent("来源时间点已超出当前录音范围");
    expect(mocks.seek).not.toHaveBeenCalled();
    expect(mocks.play).not.toHaveBeenCalled();
    view.unmount();
  });

  it("shows the saved minutes and lets the user request an update", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={queryClient}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    expect(await screen.findByRole("region", { name: "会议纪要" })).toHaveTextContent("讨论了发布计划。");
    fireEvent.click(screen.getByRole("button", { name: "生成纪要" }));
    expect(mocks.minutesGenerate).toHaveBeenCalledWith(expect.objectContaining({ target: { scope: "workspace", recordId: 7 } }));
    view.unmount();
  });

  it("announces authoritative committed versions including the first snapshot, without treating a title as a draft", async () => {
    const committed = vi.fn();
    const target = { scope: "workspace" as const, recordId: 7 };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const snapshot = { sessionId: "session-one", version: 1, title: "AI title", content: "## 摘要\n纪要", status: "ready", error: null };
    mocks.minutesGet.mockResolvedValue(snapshot);
    const panel = (ready: boolean) => <QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={target} onMinutesCommitted={ready ? committed : undefined} />
    </QueryClientProvider>;
    const view = render(panel(false));
    await screen.findByText("纪要");
    expect(committed).not.toHaveBeenCalled();
    view.rerender(panel(true));
    await waitFor(() => expect(committed).toHaveBeenCalledTimes(1));
    act(() => { queryClient.setQueryData(["voice-minutes", target], { ...snapshot, status: "running", preview: "## 摘要\n新预览" }); });
    expect(committed).toHaveBeenCalledTimes(1);
    act(() => { queryClient.setQueryData(["voice-minutes", target], { ...snapshot, version: 2 }); });
    await waitFor(() => expect(committed).toHaveBeenCalledTimes(2));
    view.rerender(panel(true));
    expect(committed).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("copies the current minutes snapshot into the editable body on request", async () => {
    const copy = vi.fn(async () => undefined);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} onCopyMinutes={copy} />
    </QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "复制到正文" }));
    expect(copy).toHaveBeenCalledWith("## 摘要\n讨论了发布计划。");
    view.unmount();
  });

  it("shows provisional minutes while generating and keeps copying disabled until complete", async () => {
    mocks.minutesGet.mockResolvedValue({ sessionId: "session-one", version: 1, content: "## 摘要\n旧纪要", preview: "## 摘要\n逐步生成的纪要", status: "running", error: null });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} onCopyMinutes={vi.fn()} />
    </QueryClientProvider>);
    expect(await screen.findByText("逐步生成的纪要")).toBeInTheDocument();
    expect(screen.queryByText("旧纪要")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "复制到正文" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "生成纪要" })).toBeDisabled();
    view.unmount();
  });

  it("shows the missing interval and lets the user retry failed recovery", async () => {
    mocks.recoveryGet.mockResolvedValue([{ id: 3, startMs: 1000, endMs: 6000, cursorMs: 1000, status: "failed", error: "连接超时" }]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={queryClient}>
      <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} />
    </QueryClientProvider>);
    expect(await screen.findByText(/0:01–0:06：补转写失败：连接超时/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试补转写" }));
    await waitFor(() => expect(mocks.recoveryRetry).toHaveBeenCalledWith({ scope: "workspace", recordId: 7 }));
    view.unmount();
  });

  it.each([true, false])("requires explicit consent before rebinding a deleted recovery credential (%s)", async confirmed => {
    mocks.confirmRecovery.mockResolvedValue(confirmed);
    mocks.recoveryGet.mockResolvedValue([
      { id: 3, startMs: 1000, endMs: 6000, cursorMs: 1000, status: "failed", credentialMissing: true, error: "原凭据已删除" },
      { id: 4, startMs: 7000, endMs: 9000, cursorMs: 7000, status: "failed", error: "网络中断" },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    const button = await screen.findByRole("button", { name: "使用当前所选 Paraformer 凭据重试" });
    expect(screen.queryByRole("button", { name: "重试补转写" })).not.toBeInTheDocument();
    expect(mocks.recoveryRetry).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(mocks.confirmRecovery).toHaveBeenCalled());
    if (confirmed) await waitFor(() => expect(mocks.recoveryRetry).toHaveBeenCalledWith({ scope: "workspace", recordId: 7 }, 42));
    else expect(mocks.recoveryRetry).not.toHaveBeenCalled();
    view.unmount(); client.clear();
  });

  it("asks for a Paraformer credential when a deleted credential cannot yet be replaced", async () => {
    mocks.settingsGet.mockResolvedValue({ speechProfile: null });
    mocks.recoveryGet.mockResolvedValue([{ id: 3, startMs: 1000, endMs: 6000, cursorMs: 1000, status: "failed", credentialMissing: true, error: "原凭据已删除" }]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "使用当前所选 Paraformer 凭据重试" }));
    expect(await screen.findByText("请先在语音设置中选择 Paraformer 引擎和凭据，再重试补转写。")).toBeInTheDocument();
    expect(mocks.recoveryRetry).not.toHaveBeenCalled();
    view.unmount(); client.clear();
  });

  it("pages Transcript by stable cursor and seeks the shared player", async () => {
    mocks.transcriptList
      .mockResolvedValueOnce({
        segments: [{ id: "first", startMs: 1_000, endMs: 1_500, text: "第一句", language: "zh" }],
        nextCursor: { startMs: 1_000, id: "first" },
      })
      .mockResolvedValueOnce({
        segments: [{ id: "second", startMs: 2_000, endMs: 2_500, text: "第二句", language: "zh" }],
        nextCursor: null,
      });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "转写" }));
    fireEvent.click(await screen.findByRole("button", { name: /第一句/ }));
    expect(mocks.seek).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByRole("button", { name: /第二句/ })).toBeInTheDocument();
    expect(mocks.transcriptList).toHaveBeenCalledWith({
      target: { scope: "workspace", recordId: 7 },
      after: { startMs: 1_000, id: "first" },
      limit: 100,
    });
  });
  it("shows committed recovery cursor and original audio truncation separately", async () => {
    const saved = await mocks.playbackGet();
    mocks.playbackGet.mockResolvedValue({ ...saved, captureWarning: "capture_fault: device lost" });
    mocks.recoveryGet.mockResolvedValue([{ id: 3, startMs: 1000, endMs: 6000, cursorMs: 3000, status: "failed", error: "network timeout" },
      { id: 4, startMs: 6000, endMs: null, cursorMs: 6000, status: "waiting", error: "worker stopped" }]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><VoiceRecordPanel target={{ scope: "workspace", recordId: 7 }} /></QueryClientProvider>);
    expect(await screen.findByText(/原音可能不完整/)).toHaveTextContent("device lost");
    expect(await screen.findByText(/已补至 0:03/)).toHaveTextContent("network timeout");
    expect(screen.getByText(/worker stopped/)).not.toHaveTextContent("已补至");
  });

});
