import { expect, it } from "vitest";
import { isProjectDocument } from "./project-document";

it.each(["报告.docx", "表.XLSX", "slides.pptx", "guide.PDF", "index.html", "index.HTM", "readme.md", "README.markdown", "笔记.txt", "C:\\项目\\说明.TXT", "/项目/支持.docx/说明.md", "/项目/.hidden/说明.txt"])("accepts supported documents %s", name => {
  expect(isProjectDocument(name)).toBe(true);
});
it.each(["图片.png", "archive.zip", "document.asd", "backup.wbk", "draft.tmp", "video.mp4", "old.doc", "file.mdown", "~$报告.docx", ".note.md", "", "folder", "/.hidden.md"])("does not manage %s", name => {
  expect(isProjectDocument(name)).toBe(false);
});
