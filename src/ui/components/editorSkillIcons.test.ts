import { expect, it } from "vitest";
import { Lightbulb, PencilLine } from "lucide-react";
import { editorSkillIcon, editorSkillIconValue } from "./editorSkillIcons";

it("renders persisted default icons the same way as named icons", () => {
  const keys = ["write", "check", "explain", "format", "scan"];
  [0x1f4dd, 0x2705, 0x1f4ac, 0x2728, 0x1f524].forEach((point, index) => {
    const stored = String.fromCodePoint(point);
    expect(editorSkillIconValue(stored)).toBe(keys[index]);
    expect(editorSkillIcon(stored, "modify")).toBe(editorSkillIcon(keys[index], "modify"));
  });
});

it("uses the result mode for automatic and unrecognized icons", () => {
  expect(editorSkillIcon(null, "answer")).toBe(Lightbulb);
  expect(editorSkillIcon("old custom label", "modify")).toBe(PencilLine);
});
