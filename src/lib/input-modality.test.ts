import { describe, expect, it, vi } from "vitest";
import { installInputModality } from "./input-modality";

describe("input modality", () => {
  it("keeps pointer text editing quiet and restores focus for keyboard navigation", () => {
    const doc = document.implementation.createHTMLDocument();
    const input = doc.createElement("input");
    doc.body.append(input);
    installInputModality(doc);
    expect(doc.documentElement.dataset.inputModality).toBe("pointer");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(doc.documentElement.dataset.inputModality).toBe("pointer");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(doc.documentElement.dataset.inputModality).toBe("keyboard");
    input.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(doc.documentElement.dataset.inputModality).toBe("pointer");
    doc.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(doc.documentElement.dataset.inputModality).toBe("keyboard");
  });

  it("installs once and preserves keyboard mode on rerender", () => {
    const doc = document.implementation.createHTMLDocument();
    const listen = vi.spyOn(doc, "addEventListener");
    installInputModality(doc);
    doc.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    installInputModality(doc);
    expect(listen).toHaveBeenCalledTimes(2);
    expect(doc.documentElement.dataset.inputModality).toBe("keyboard");
  });
});
