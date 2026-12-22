import { CheckCheck, Languages, Lightbulb, PencilLine, ScanText, SlidersHorizontal, TextCursorInput, type LucideIcon } from "lucide-react";

export const editorSkillIconOptions = [
  { value: "", label: "自动", icon: SlidersHorizontal },
  { value: "write", label: "写作", icon: PencilLine },
  { value: "check", label: "校对", icon: CheckCheck },
  { value: "explain", label: "解释", icon: Lightbulb },
  { value: "format", label: "排版", icon: TextCursorInput },
  { value: "scan", label: "提取文字", icon: ScanText },
  { value: "trans", label: "翻译", icon: Languages },
];

// Older workspaces store the original Unicode characters in the icon column.
// Decode those persisted values only. The UI always renders a Lucide component.
const legacyIconKeys = new Map([
  ["\u{1F4DD}", "write"],
  ["\u2705", "check"],
  ["\u{1F4AC}", "explain"],
  ["\u2728", "format"],
  ["\u{1F524}", "scan"],
]);

export function editorSkillIconValue(value: string | null | undefined): string {
  const key = value?.trim() ?? "";
  const normalized = legacyIconKeys.get(key) ?? key;
  return editorSkillIconOptions.some(option => option.value === normalized) ? normalized : "";
}
export function editorSkillIcon(value: string | null | undefined, resultMode: string): LucideIcon {
  const key = editorSkillIconValue(value);
  return editorSkillIconOptions.find(option => key && option.value === key)?.icon ?? (resultMode === "answer" ? Lightbulb : PencilLine);
}
