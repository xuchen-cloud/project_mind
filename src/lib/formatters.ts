import type { DocumentRecord, TodoRecord } from "./types";

const homeDate = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" });
const homeTime = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function formatHomeDate(value: string | number, withTime = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return withTime ? `${homeDate.format(date)} ${homeTime.format(date)}` : homeDate.format(date);
}

const monthAndDay = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });

export function formatRecentTime(value: string | number, now = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const elapsed = now.getTime() - date.getTime();
  if (elapsed >= 0 && elapsed < 60_000) return "刚刚";
  if (date.toDateString() === now.toDateString()) return `今天 ${homeTime.format(date)}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${homeTime.format(date)}`;
  return date.getFullYear() === now.getFullYear() ? monthAndDay.format(date) : homeDate.format(date);
}

export function formatDateTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function formatRelativeSessionTime(value: string) {
  const date = new Date(value);
  const delta = Date.now() - date.getTime();
  const minutes = Math.round(delta / 60000);
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  if (hours < 48) return "Yesterday";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
}

export function formatOverviewDate(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(new Date(value))
    .replace(",", " •");
}

export function formatDocumentMeta(document: DocumentRecord) {
  const extension = document.name.includes(".")
    ? document.name.split(".").pop()?.toUpperCase()
    : null;
  const relative = formatRelativeSessionTime(document.updatedAt);
  return extension ? `${extension} • ${relative}` : relative;
}

export function formatTaskDate(todo: TodoRecord) {
  const source = todo.updatedAt || todo.createdAt;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(
    new Date(source),
  );
}

export function roundToHalfHourLocal() {
  const now = new Date();
  const minutes = now.getMinutes();
  const rounded = minutes < 30 ? 30 : 60;
  now.setMinutes(rounded, 0, 0);
  if (rounded === 60) now.setHours(now.getHours() + 1, 0, 0, 0);
  return now.toISOString().slice(0, 16);
}

export function latestTodoSummary(todo: TodoRecord) {
  return todo.progresses[0]?.content || "等待补充进展";
}

export function taskTone(todo: TodoRecord) {
  if (todo.status === "finished") return "complete";
  if (todo.priority === "urgent_important" || todo.priority === "urgent_not_important") {
    return "critical";
  }
  return "active";
}

export function fileHref(path: string) {
  const normalized = path.replace(/\\/g, "/");

  if (/^[A-Za-z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }

  if (normalized.startsWith("//")) {
    return `file:${encodeURI(normalized)}`;
  }

  return `file://${encodeURI(normalized)}`;
}

export function fileUriToPath(fileUri: string) {
  try {
    const url = new URL(fileUri);
    // Tauri's local asset protocol is a file-backed URL too.  Older notes can
    // contain only `src="asset:///…"` without the newer data-path attribute;
    // treating it like a file URL lets image AI recover the original path.
    if (url.protocol !== "file:" && url.protocol !== "asset:") {
      return "";
    }

    const pathname = decodeURIComponent(url.pathname);
    if (url.host && url.host.toLowerCase() !== "localhost") {
      return `\\\\${url.host}${pathname.replace(/\//g, "\\")}`;
    }

    if (/^\/[A-Za-z]:\//.test(pathname)) {
      return pathname.slice(1).replace(/\//g, "\\");
    }

    return pathname;
  } catch {
    const fallback = fileUri.replace(/^(?:file|asset):\/\//i, "");

    try {
      const decoded = decodeURIComponent(fallback);

      if (decoded.startsWith("//")) {
        return `\\\\${decoded.slice(2).replace(/\//g, "\\")}`;
      }

      if (/^[A-Za-z]:\//.test(decoded)) {
        return decoded.replace(/\//g, "\\");
      }

      return decoded;
    } catch {
      return fallback;
    }
  }
}

export function projectPath(projectId: number, focus?: string) {
  return focus
    ? `/projects/${projectId}?focus=${encodeURIComponent(focus)}`
    : `/projects/${projectId}`;
}

export function recordPath(projectId: number, noteId: number) {
  return `/projects/${projectId}/records/${noteId}`;
}

export function recordFocusId(noteId: number) {
  return `record-${noteId}`;
}

export function preserveRecordFilters(path: string, currentSearch: string | URLSearchParams) {
  const [pathname, targetSearch = ""] = path.split("?", 2);
  const targetParams = new URLSearchParams(targetSearch);
  const currentParams =
    typeof currentSearch === "string"
      ? new URLSearchParams(currentSearch)
      : currentSearch;

  for (const key of ["recordQuery", "recordTag"] as const) {
    const value = currentParams.get(key);
    if (value !== null) {
      targetParams.set(key, value);
    }
  }

  const nextSearch = targetParams.toString();
  return nextSearch ? `${pathname}?${nextSearch}` : pathname;
}

export function parseFocusRecordId(focus: string | null) {
  const match = focus?.match(/^record-(\d+)$/u);
  return match ? Number(match[1]) : null;
}

export function parseFocusTodoId(focus: string | null) {
  const match = /^todo-(\d+)$/u.exec(focus ?? "");
  return match ? Number.parseInt(match[1] ?? "", 10) : null;
}

export function workspacePath() {
  return "/workspace";
}

export function parseRouteId(value?: string) {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
