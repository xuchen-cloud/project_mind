import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConversationHistoryPage } from "./ConversationHistoryPage";

vi.mock("../home/LazySidebarSessions", () => ({ LazySidebarSessions: (props: { query: string; enabled: boolean; presentation: string; onChooseSession?: unknown }) => <div data-testid="sessions" data-enabled={props.enabled} data-presentation={props.presentation} data-custom-open={!!props.onChooseSession}>{props.query}</div> }));

describe("ConversationHistoryPage", () => {
  it("preserves search across visibility changes and focuses only the focused visible tab", () => {
    const props = { workspaceRoot: "/workspace", projectId: null, visible: false, focused: false };
    const { rerender } = render(<ConversationHistoryPage {...props} />);
    expect(document.activeElement?.getAttribute("aria-label")).not.toBe("查找会话");
    rerender(<ConversationHistoryPage {...props} visible focused />);
    const search = screen.getByRole("textbox", { name: "查找会话" });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "历史查询" } });
    rerender(<ConversationHistoryPage {...props} />);
    expect(screen.getByTestId("sessions").getAttribute("data-enabled")).toBe("false");
    rerender(<ConversationHistoryPage {...props} visible focused />);
    expect((screen.getByRole("textbox", { name: "查找会话" }) as HTMLInputElement).value).toBe("历史查询");
    expect(screen.getByTestId("sessions").getAttribute("data-presentation")).toBe("history");
    expect(screen.getByTestId("sessions").getAttribute("data-custom-open")).toBe("false");
  });
});
