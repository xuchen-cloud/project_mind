import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plainMinutes, VoiceMinutesContent } from "./VoiceMinutesContent";

afterEach(cleanup);

describe("VoiceMinutesContent", () => {
  it("renders generated sections with readable paragraphs, emphasis and lists", () => {
    const { container } = render(<VoiceMinutesContent content={"## 摘要\n讨论了**发布计划**。\n\n## 关键讨论\n- 确认范围\n- 沟通时间\n\n## 已确认决策\n1. 周五发布\n2. 提前验收\n\n## 行动项\n张三确认范围。\n\n## 待确认问题\n上线时间？"} />);
    expect(screen.getAllByRole("heading").map(node => node.textContent)).toEqual(["摘要", "关键讨论", "已确认决策", "行动项", "待确认问题"]);
    expect(container.querySelector("strong")).toHaveTextContent("发布计划");
    expect(container.querySelector("ul")).toHaveTextContent("确认范围");
    expect(container.querySelector("ol")).toHaveTextContent("周五发布");
  });

  it("shows task status as read-only content without checkbox controls", () => {
    render(<VoiceMinutesContent content={"## 行动项\n- [ ] 张三确认范围\n- [x] 李四完成验收"} />);
    expect(screen.getByRole("img", { name: "待完成" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "已完成" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("updates incomplete streamed Markdown and preserves plain text", () => {
    const { rerender, container } = render(<VoiceMinutesContent content={"第一行\n第二行"} />);
    expect(container.querySelector("p")?.textContent).toBe("第一行\n第二行");
    rerender(<VoiceMinutesContent content={"## 摘要\n正在**生成"} />);
    expect(screen.getByRole("heading", { name: "摘要" })).toBeInTheDocument();
    expect(screen.getByText("正在**生成")).toBeInTheDocument();
    rerender(<VoiceMinutesContent content={"## 摘要\n正在**生成**"} />);
    expect(container.querySelector("strong")).toHaveTextContent("生成");
    rerender(<VoiceMinutesContent content="" />);
    expect(container.textContent).toBe("");
  });

  it("keeps model HTML and unsafe URLs inert", () => {
    const { container } = render(<VoiceMinutesContent content={'<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>\n\n[危险链接](javascript:alert(1))\n\n![附件](https://example.com/image.png)'} />);
    expect(container.querySelector("img, script, a, iframe, input")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(screen.getByText("危险链接")).toBeInTheDocument();
    expect(screen.getByText("附件")).toBeInTheDocument();
  });
});

describe("minutes citations", () => {
  it("renders exact timestamp markers as accessible buttons including zero", () => {
    const onCitation = vi.fn();
    render(<VoiceMinutesContent content="确认上线。[[t:221000]] 开始[[t:0]]" onCitation={onCitation} />);
    fireEvent.click(screen.getByRole("button", { name: "查看 3:41 的原文" }));
    expect(onCitation).toHaveBeenLastCalledWith(221000);
    fireEvent.click(screen.getByRole("button", { name: "查看 0:00 的原文" }));
    expect(onCitation).toHaveBeenLastCalledWith(0);
  });
  it("leaves timestamps and controls out of plain and rich selections", () => {
    const { container } = render(<VoiceMinutesContent content="**日期** 12:30。[[t:221000]]下一项[[t:0]]" onCitation={vi.fn()} />);
    const body = container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(body);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboard = { setData: vi.fn() };
    fireEvent.copy(body, { clipboardData: clipboard });
    expect(clipboard.setData).toHaveBeenCalledWith("text/plain", "日期 12:30。下一项");
    expect(clipboard.setData).toHaveBeenCalledWith("text/html", "<strong>日期</strong> 12:30。下一项");
    selection.removeAllRanges();
  });

  it("hides markers in previews and preserves malformed markers as text", () => {
    const { container } = render(<VoiceMinutesContent content="正文[[t:0]] [[t:-1]] [[t:1.5]]" />);
    expect(container.textContent).toBe("正文 [[t:-1]] [[t:1.5]]");
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("removes citations for copy without changing Markdown or raw text", () => {
    expect(plainMinutes("## 摘要\n**确认**[[t:221000]] [[t:0]]")).toBe("## 摘要\n**确认** ");
    expect(plainMinutes("<script>无标记</script>\n- **保留** [[t:-1]]")).toBe("<script>无标记</script>\n- **保留** [[t:-1]]");
  });
});
