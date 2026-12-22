import type { ReactNode } from "react";
import { File, MessageSquare, Search, SquarePen } from "lucide-react";
import { formatRecentTime } from "../../lib/formatters";
import type { ContentObject } from "../../lib/project-content-layout";
import { Button } from "../../ui/components";
import "./project-home.css";

interface ProjectHomeHeaderProps {
  onSearch: () => void;
  quickNoteOpen: boolean;
  onToggleQuickNote: () => void;
  quickNoteId: string;
}

export function ProjectHomeHeader({ onSearch, quickNoteOpen, onToggleQuickNote, quickNoteId }: ProjectHomeHeaderProps) {
  return <div className="project-home-actions">
    <Button className="project-home-search" leadingIcon={<Search size={18} />} onClick={onSearch}>
      <span className="project-home-search__label">搜索本项目的记录、文件和会话…</span>
      <kbd aria-hidden="true">⌘ K</kbd>
    </Button>
    <Button className="project-home-compose" variant="ghost" leadingIcon={<SquarePen size={16} />}
      aria-expanded={quickNoteOpen} aria-controls={quickNoteId} onClick={onToggleQuickNote}>
      {quickNoteOpen ? "收起速记" : "速记"}
    </Button>
  </div>;
}

type HomeRecentItem = ContentObject & { visitedAt: number };

export function ProjectHomeRecentList({ items, visited, updates = [], historyAction, onOpen }: {
  items: HomeRecentItem[];
  updates?: HomeRecentItem[];
  visited: boolean;
  historyAction?: ReactNode;
  onOpen: (item: ContentObject) => void;
}) {
  const primary = items.slice(0, 12);
  const seen = new Set(items.map(item => `${item.kind}:${item.id}`));
  const supplemental = visited && items.length > 0 && items.length <= 5
    ? updates.filter(item => {
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 12 - primary.length)
    : [];
  const renderItem = (item: HomeRecentItem) => {
    const Icon = item.kind === "session" ? MessageSquare : File;
    return <Button key={`${item.kind}:${item.id}`} variant="ghost" className="project-home-recent" onClick={() => onOpen(item)}>
      {item.kind !== "record" && <span className="project-home-recent__icon"><Icon size={16} /></span>}
      <span className="project-home-recent__content">
        <span className="project-home-recent__title">{item.title || "未命名"}</span>
      </span>
      <span className="project-home-recent__kind">{item.kind === "record" ? "记录" : item.kind === "file" ? "文件" : "会话"}</span>
      <time dateTime={Number.isFinite(item.visitedAt) ? new Date(item.visitedAt).toISOString() : undefined}>{formatRecentTime(item.visitedAt)}</time>
    </Button>;
  };
  return <section className="project-home-recents" aria-label={visited ? "最近访问" : "最近更新"}>
    <div className="project-home-recents__heading">
      <h2>{visited ? "最近访问" : "最近更新"}</h2>
      {historyAction}
    </div>
    {primary.length ? primary.map(renderItem) : <p>暂无内容，可以先写一条速记。</p>}
    {supplemental.length ? <>
      <h3 className="project-home-recents__updates">最近更新</h3>
      {supplemental.map(renderItem)}
    </> : null}
  </section>;
}
