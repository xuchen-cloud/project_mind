import { Button as LayoutButton } from "../../ui/shadcn/button";
import { useEffect, useId, useRef, useState } from "react";
import { Folder, FileText, MessageSquare } from "lucide-react";
import { formatRecentTime } from "../../lib/formatters";
import { useRecentContent } from "../../state/layout-recents";
import type { ProjectListItem, WorkspaceSearchResult } from "../../lib/types";
import { projectMindApi } from "../../services/projectMindApi";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  sessionSummariesBindingOptions,
  sessionSummariesQueryOptions,
} from "../../lib/session-summaries";
import type { DshSessionSummaries } from "../../services/dshAssistantApi";
import { openProjectContent } from "../../services/projectContentApi";
import { HomeSidebarList } from "../home/HomeSidebarList";
import { Button, Dialog, SearchField } from "../../ui/components";
import { SingleChoice } from "../../ui/components/SingleChoice";
import "./layout-search-dialog.css";

interface Props {
  workspaceRoot: string;
  workspaceName: string;
  activeProjectId: number | null;
  initialScope: "project" | "workspace";
  projects: ProjectListItem[];
  onClose: () => void;
  onSelect: (result: WorkspaceSearchResult) => void;
}
const categories = [
  "全部",
  "项目",
  "记录",
  "待办",
  "文件",
  "会话",
  "联系人",
] as const;
const category = (kind: WorkspaceSearchResult["kind"]) =>
  kind === "project"
    ? "项目"
    : kind === "todo"
      ? "待办"
      : kind === "document"
        ? "文件"
        : kind === "contact"
          ? "联系人"
          : "记录";
export function LayoutSearchDialog({
  workspaceRoot,
  workspaceName,
  activeProjectId,
  initialScope,
  projects,
  onClose,
  onSelect,
}: Props) {
  const [scope, setScope] = useState(
    activeProjectId === null ? "workspace" : initialScope,
  );
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<string>("全部");
  const [results, setResults] = useState<WorkspaceSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const recents = useRecentContent(workspaceRoot, activeProjectId);
  const client = useQueryClient();
  const binding = useQuery(sessionSummariesBindingOptions(workspaceRoot));
  const sessionScope = scope === "project" ? activeProjectId : null;
  const summaries = useQuery({
    ...sessionSummariesQueryOptions(
      binding.data ?? { workspaceId: "", generation: "" },
      sessionScope,
    ),
    enabled: !!binding.data && !!query.trim(),
  });
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const visible = results.filter(
    (r) =>
      (scope !== "project" || r.projectId === activeProjectId) &&
      (filter === "全部" || category(r.kind) === filter),
  );
  const cachedSessions = binding.data
    ? client
        .getQueriesData<DshSessionSummaries>({
          queryKey: [
            "agent",
            "session-summaries",
            binding.data.workspaceId,
            binding.data.generation,
          ],
        })
        .flatMap(([key, data]) =>
          scope === "workspace" || key[4] === activeProjectId
            ? (data?.items ?? []).map((item) => ({
                ...item,
                projectId: key[4] as number | null,
              }))
            : [],
        )
    : [];
  const uniqueSessions = cachedSessions.filter((item, index, items) =>
    items.findIndex((candidate) => candidate.id === item.id && candidate.projectId === item.projectId) === index,
  );
  const sessions = uniqueSessions.filter(
    (item) =>
      !!query.trim() &&
      (filter === "全部" || filter === "会话") &&
      item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const recentItems =
    !query.trim() && scope === "project"
      ? recents.filter(
          (item) =>
            filter === "全部" ||
            ((item.kind === "session" || item.kind === "session-history")
              ? filter === "会话"
              : item.kind === "file"
                ? filter === "文件"
                : filter === "记录"),
        )
      : [];
  const openRecent = (item: (typeof recents)[number]) =>
    openProjectContent({
      workspaceRoot,
      projectId: activeProjectId,
      object: item,
    }).then(onClose, (reason) => setError(String(reason)));
  const openSession = async (item: (typeof sessions)[number]) => {
    try {
      await openProjectContent({
        workspaceRoot,
        projectId: item.projectId,
        object: { kind: "session", id: item.id, title: item.title },
      });
      onClose();
    } catch (reason) {
      setError(String(reason));
    }
  };
  const displayedError =
    error || String(binding.error ?? summaries.error ?? "");
  useEffect(() => {
    let cancelled = false;
    setResults([]);
    setError("");
    setIndex(0);
    if (!query.trim()) {
      setLoading(false);
      setResults(
        (scope === "workspace" ? projects : []).map((project) => ({
          kind: "project",
          id: project.id,
          projectId: project.id,
          title: project.name,
          subtitle: "项目",
          matchedText: "",
        })),
      );
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      projectMindApi
        .workspaceSearch({
          query: query.trim(),
          ...(scope === "project" && activeProjectId !== null
            ? { projectId: activeProjectId }
            : {}),
        })
        .then((rows) => {
          if (!cancelled) setResults(rows);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, scope, activeProjectId, workspaceRoot, projects]);
  useEffect(() => {
    setIndex(0);
  }, [filter, scope, query, visible.length, sessions.length]);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [index]);
  const select = (result: WorkspaceSearchResult) => {
    onSelect(result);
    onClose();
  };
  return (
    <Dialog
      open
      title="搜索"
      onClose={onClose}
      initialFocusRef={input}
      positionClassName="layout-search-backdrop"
      widthClassName="layout-search-surface"
      bodyClassName="layout-search-body"
      headerClassName="layout-search-header"
      headerActions={
        <SingleChoice ariaLabel="搜索范围" value={scope}
          options={[{ value: "project", label: "本项目", disabled: activeProjectId === null }, { value: "workspace", label: "整个工作区" }]}
          onValueChange={(value) => setScope(value as "project" | "workspace")}
        />
      }
    >
      <SearchField
        variant="finder"
        ref={input}
        role="combobox"
        aria-label="搜索记录、项目和文件"
        aria-controls={id}
        aria-expanded={true}
        aria-activedescendant={
          visible[index] ||
          sessions[index - visible.length] ||
          recentItems[index]
            ? `${id}-${index}`
            : undefined
        }
        placeholder="搜索记录、项目和文件"
        value={query}
        loading={loading}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setIndex((i) =>
              visible.length + sessions.length + recentItems.length
                ? (i +
                    (e.key === "ArrowDown" ? 1 : -1) +
                    visible.length +
                    sessions.length +
                    recentItems.length) %
                  (visible.length + sessions.length + recentItems.length)
                : 0,
            );
          }
          if (
            e.key === "Enter" &&
            !visible[index] &&
            sessions[index - visible.length]
          ) {
            e.preventDefault();
            void openSession(sessions[index - visible.length]);
          }
          if (e.key === "Enter" && recentItems[index]) {
            e.preventDefault();
            void openRecent(recentItems[index]);
          }
          if (e.key === "Enter" && visible[index]) {
            e.preventDefault();
            select(visible[index]);
          }
        }}
      />
      <div
        className="layout-search-categories"
        role="group"
        aria-label="结果分类"
      >
        {categories.map((c) => (
          <Button
            key={c}
            variant="ghost"
            aria-pressed={filter === c}
            onClick={() => {
              setFilter(c);
              input.current?.focus();
            }}
          >
            {c}
          </Button>
        ))}
      </div>
      <HomeSidebarList
        label="搜索结果滚动区域"
        searchKey={query}
        scrollRef={list}
      >
        <div
          id={id}
          role="listbox"
          aria-label="搜索结果"
          className="layout-search-results"
        >
          {visible.map((r, i) => (
            <LayoutButton asChild variant="layout" size="layout" key={`${r.kind}-${r.id}`}><div
              id={`${id}-${i}`}
              role="option"
              aria-selected={index === i}
              className="layout-search-result"
              onPointerMove={() => setIndex(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => select(r)}
            >
              {r.kind === "project" ? (
                <Folder size={18} aria-hidden="true" />
              ) : r.kind === "document" ? (
                <FileText size={18} aria-hidden="true" />
              ) : null}
              <div>
                <strong>{r.title}</strong>
                {query.trim() &&
                r.matchedText &&
                r.matchedText !== r.title &&
                r.matchedText !== r.subtitle ? (
                  <p>{r.matchedText}</p>
                ) : null}
                {query.trim() && r.subtitle && r.subtitle !== r.title ? (
                  <small>{r.subtitle}</small>
                ) : null}
              </div>
            </div></LayoutButton>
          ))}
          {sessions.map((item, i) => (
            <LayoutButton asChild variant="layout" size="layout" key={`session-${item.projectId}-${item.id}`}><div
              id={`${id}-${visible.length + i}`}
              role="option"
              aria-selected={index === visible.length + i}
              className="layout-search-result"
              onPointerMove={() => setIndex(visible.length + i)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                void openSession(item);
              }}
            >
              <span>会话</span>
              <div>
                <strong>{item.title}</strong>
                <small>
                  {item.projectId === null
                    ? workspaceName
                    : (projects.find((project) => project.id === item.projectId)
                        ?.name ?? `项目 ${item.projectId}`)}
                </small>
              </div>
            </div></LayoutButton>
          ))}
          {recentItems.map((item, i) => (
            <LayoutButton asChild variant="layout" size="layout" key={`${item.kind}-${item.id}`}><div
              role="option"
              id={`${id}-${i}`}
              aria-selected={index === i}
              className="layout-search-result"
              onPointerMove={() => setIndex(i)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                void openRecent(item);
              }}
            >
              {(item.kind === "session" || item.kind === "session-history") ? <MessageSquare size={18} aria-hidden="true" /> : item.kind === "file" ? <FileText size={18} aria-hidden="true" /> : null}
              <div><strong>{item.title}</strong><small>{(item.kind === "session" || item.kind === "session-history") ? "会话" : item.kind === "file" ? "文件" : "记录"}</small></div>
              <time>{formatRecentTime(item.visitedAt)}</time>
            </div></LayoutButton>
          ))}
          {displayedError ? (
            <p role="alert">搜索失败：{displayedError}</p>
          ) : null}
          {!visible.length &&
            !sessions.length &&
            !(scope === "project" && !query.trim() && recentItems.length) &&
            !displayedError && (
              <p role="status">
                {loading
                  ? "正在搜索…"
                  : query.trim()
                    ? "没有找到匹配结果"
                    : "输入关键词搜索工作区内容"}
              </p>
            )}
        </div>
      </HomeSidebarList>
      {scope === "workspace" && query.trim() ? (
        <p className="layout-search-coverage">
          跨项目会话仅搜索已加载的会话；工作区会话按需加载。
        </p>
      ) : null}
      <footer className="layout-search-footer">
        <span>
          {scope === "project"
            ? (projects.find((p) => p.id === activeProjectId)?.name ?? "本项目")
            : workspaceName}
        </span>
        <span>↑ ↓ 选择　↵ 打开　Esc 关闭</span>
      </footer>
    </Dialog>
  );
}
