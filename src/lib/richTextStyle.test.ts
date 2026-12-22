import { expect, it } from "vitest";
import { applyRichTextStyleVariables, DEFAULT_RICH_TEXT_STYLE_SETTINGS } from "./richTextStyle";

it("keeps saved reading preferences independent of the layout defaults", () => {
  const target = document.createElement("div");
  const settings = structuredClone(DEFAULT_RICH_TEXT_STYLE_SETTINGS);
  settings.body.fontSizePx = 18;
  applyRichTextStyleVariables(target, settings);
  expect(target.style.getPropertyValue("--rich-text-body-font-size")).toBe("18px");
  expect(target).toHaveAttribute("data-custom-rich-text");
  applyRichTextStyleVariables(target, DEFAULT_RICH_TEXT_STYLE_SETTINGS);
  expect(target).not.toHaveAttribute("data-custom-rich-text");
});
