export interface FileViewPreference { tree: boolean; expanded: string[] }
const session = new Map<string, FileViewPreference>();
export const fileViewPreferences = {
  read(scope: string): FileViewPreference {
    const cached = session.get(scope);
    if (cached) return cached;
    try {
      const raw = typeof window.localStorage?.getItem === "function" ? window.localStorage.getItem(`file-view:${scope}`) : null;
      if (raw) {
        const value = JSON.parse(raw) as FileViewPreference;
        if (typeof value.tree === "boolean" && Array.isArray(value.expanded) && value.expanded.every(path => typeof path === "string")) return value;
      }
    } catch { /* Preferences may be unavailable in this webview. */ }
    return { tree: true, expanded: [] };
  },
  write(scope: string, change: Partial<FileViewPreference>) {
    const value = { ...this.read(scope), ...change };
    session.set(scope, value);
    try {
      window.localStorage?.setItem?.(`file-view:${scope}`, JSON.stringify(value));
    } catch { /* The session preference remains available when storage is full. */ }
  },
};
export function fileRelativePath(path: string, root: string) {
  const prefix = root.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  const normalized = path.replaceAll("\\", "/");
  return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : "";
}
export function matchesFileFilter(name: string, relative: string, tags: readonly { id: number; label: string }[], filter?: { query: string; tagId: number | null }) {
  const query = filter?.query.trim().toLowerCase().replaceAll("\\", "/") ?? "";
  return (!query || name.toLowerCase().includes(query) || relative.toLowerCase().includes(query) || tags.some(tag => tag.label.toLowerCase().includes(query)))
    && (filter?.tagId == null || tags.some(tag => tag.id === filter.tagId));
}

export function fileParentPath(relativePath: string) {
  const separator = relativePath.lastIndexOf("/");
  return separator < 0 ? "根目录" : relativePath.slice(0, separator);
}
