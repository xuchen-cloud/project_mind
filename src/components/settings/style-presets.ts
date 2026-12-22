import { cloneRichTextStyleSettings, createPresetFontSelection, DEFAULT_RICH_TEXT_STYLE_SETTINGS } from "../../lib/richTextStyle";

const compact = cloneRichTextStyleSettings(DEFAULT_RICH_TEXT_STYLE_SETTINGS);
compact.body.lineHeight = 1.4;
compact.body.paragraphSpacingBeforePx = 4;
compact.list.lineHeight = 1.4;
compact.list.paragraphSpacingBeforePx = 6;
compact.headings.paragraphSpacingBeforePx = 8;

const spacious = cloneRichTextStyleSettings(DEFAULT_RICH_TEXT_STYLE_SETTINGS);
spacious.body.fontSizePx = 16;
spacious.body.lineHeight = 1.9;
spacious.body.paragraphSpacingBeforePx = 12;
spacious.list.fontSizePx = 16;
spacious.list.lineHeight = 1.9;
spacious.list.paragraphSpacingBeforePx = 14;
spacious.headings.h1SizePx = 28;
spacious.headings.h2SizePx = 23;
spacious.headings.h3SizePx = 19;
spacious.headings.h4SizePx = 16;
spacious.headings.paragraphSpacingBeforePx = 18;

const book = cloneRichTextStyleSettings(spacious);
book.body.fontFamily = createPresetFontSelection("source_serif");
book.headings.fontFamily = createPresetFontSelection("source_serif");
book.list.fontFamily = createPresetFontSelection("source_serif");
book.body.lineHeight = 1.8;
book.list.lineHeight = 1.8;

export const EDITOR_STYLE_PRESETS = [
  { id: "default", label: "系统默认", description: "均衡清晰，适合日常记录", settings: cloneRichTextStyleSettings(DEFAULT_RICH_TEXT_STYLE_SETTINGS) },
  { id: "compact", label: "紧凑", description: "收拢间距，快速浏览更多内容", settings: compact },
  { id: "spacious", label: "舒展", description: "更大字号，留出阅读空间", settings: spacious },
  { id: "book", label: "书籍", description: "衬线字体，适合长文阅读", settings: book },
];
