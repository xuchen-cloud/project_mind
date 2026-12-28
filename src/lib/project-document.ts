export const PROJECT_DOCUMENT_EXTENSIONS = ["docx", "xlsx", "pptx", "pdf", "html", "htm", "md", "markdown", "txt"];
export const PROJECT_DOCUMENT_FORMATS = "Word、Excel、PowerPoint、PDF、HTML、Markdown 和 TXT";
export const PROJECT_DOCUMENT_FILTER = { name: "项目文档", extensions: PROJECT_DOCUMENT_EXTENSIONS };

/** Accept local paths from either platform as well as document names. */
export function isProjectDocument(name: string): boolean {
  const file = name.split(/[\\/]/).pop() ?? "";
  if (!file || file.startsWith(".") || file.startsWith("~$")) return false;
  const extension = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  return file.includes(".") && PROJECT_DOCUMENT_EXTENSIONS.includes(extension);
}
