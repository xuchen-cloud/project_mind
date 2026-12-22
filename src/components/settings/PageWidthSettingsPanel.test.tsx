import { useLayoutTheme } from "../layout/useLayoutTheme";
import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useLayoutMode } from "../../state/layout-mode";
import { PageWidthSettingsPanel } from "./PageWidthSettingsPanel";

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  useLayoutMode.setState({ mode: "classic", theme: "system" });
});

it("selects both layouts through the settings and retains the choice after remount", () => {
  const view = render(<PageWidthSettingsPanel />);
  expect(screen.getByRole("button", { name: "经典版" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "新版" }));
  expect(screen.getByRole("button", { name: "新版" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(localStorage.getItem("mind.layout")).toBe("modern");
  view.unmount();
  render(<PageWidthSettingsPanel />);
  expect(screen.getByRole("button", { name: "新版" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "经典版" }));
  expect(useLayoutMode.getState().mode).toBe("classic");
  expect(localStorage.getItem("mind.layout")).toBe("classic");
});

it("reports a storage failure without changing the selected layout", () => {
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota exceeded");
  });
  render(<PageWidthSettingsPanel />);
  fireEvent.click(screen.getByRole("button", { name: "新版" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "无法保存布局偏好，已保留当前布局",
  );
  expect(screen.getByRole("button", { name: "经典版" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(useLayoutMode.getState().mode).toBe("classic");
});

it("resolves the system theme, supports keyboard overrides, and restores classic without losing the choice", async () => {
  const listener = new EventTarget();
  const system = Object.assign(listener, { matches: false });
  const user = userEvent.setup();
  vi.stubGlobal("matchMedia", () => system);
  function Appearance() {
    useLayoutTheme(useLayoutMode(state => state.mode === "modern"));
    return <PageWidthSettingsPanel />;
  }
  const root = document.documentElement;
  document.body.toggleAttribute("data-ds-dark-theme", true);
  try {
    render(<Appearance />);
    await user.click(screen.getByRole("button", {name: "新版"}));
    expect(root.dataset.theme).toBe("light");
    expect(document.body).not.toHaveAttribute("data-ds-dark-theme");
    system.matches = true;
    act(() => { system.dispatchEvent(new Event("change")); });
    expect(root.dataset.theme).toBe("dark");
    await user.click(screen.getByRole("radio", {name: "跟随系统"}));
    await user.keyboard("{ArrowRight}{Enter}");
    expect(root.dataset.theme).toBe("light");
    act(() => { system.dispatchEvent(new Event("change")); });
    expect(root.dataset.theme).toBe("light");
    await user.click(screen.getByRole("radio", {name: "深色"}));
    expect(root.dataset.theme).toBe("dark");
    await user.click(screen.getByRole("button", {name: "经典版"}));
    expect(root.dataset.theme).toBeUndefined();
    expect(root).not.toHaveClass("mind-modern");
    expect(document.body).toHaveAttribute("data-ds-dark-theme");
    expect(localStorage.getItem("mind.layout.theme")).toBe("dark");
  } finally {
    document.body.removeAttribute("data-ds-dark-theme");
    vi.unstubAllGlobals();
  }
});
