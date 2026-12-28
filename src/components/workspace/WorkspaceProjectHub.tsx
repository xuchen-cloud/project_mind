import { Button as LayoutButton } from "../../ui/shadcn/button";
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowRight,
  ChevronsUpDown,
  CornerUpLeft,
  Search,
  SquarePen, FolderOpen, NotebookPen, Plus, Settings2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRecentProjects } from "../../state/layout-recents";
import { formatRecentTime } from "../../lib/formatters";
import type { ProjectListItem } from "../../lib/types";
import { Button, SingleChoice } from "../../ui/components";
import { HomeIdentityIcon } from "../home/HomeCover";
import { readHomeIdentity } from "../home/homeIdentity";
import { watchEdges } from "../markdown/scrollEdges";
import "./workspace-project-hub.css";

type Filter = "all" | "open" | "closed";
export function selectHubProjects(
  projects: ProjectListItem[],
  opened: number[],
  filter: Filter,
  alpha: boolean,
  visits: ReadonlyMap<number, { visitedAt: number }> = new Map(),
) {
  const openIds = new Set(opened);
  return projects
    .filter(
      (p) => filter === "all" || openIds.has(p.id) === (filter === "open"),
    )
    .sort((a, b) =>
      alpha
        ? a.name.localeCompare(b.name, "zh-CN")
        : (visits.get(b.id)?.visitedAt ?? 0) -
            (visits.get(a.id)?.visitedAt ?? 0) ||
          b.updatedAt.localeCompare(a.updatedAt),
    );
}
function ProjectGlyph({ id, rootPath }: { id: number; rootPath: string }) {
  const [icon, setIcon] = useState("Compass");
  useEffect(() => {
    let active = true;
    const load = () =>
      void readHomeIdentity(`project:${rootPath}`)
        .then((value) => {
          if (active) setIcon(value?.icon || "Compass");
        })
        .catch(() => undefined);
    load();
    window.addEventListener("home-identity-changed", load);
    return () => {
      active = false;
      window.removeEventListener("home-identity-changed", load);
    };
  }, [rootPath]);
  return (
    <span className="workspace-project-hub__glyph" data-color={id % 4}>
      <HomeIdentityIcon name={icon} size={18} />
    </span>
  );
}
export function WorkspaceProjectHub({
  name,
  workspaceRoot,
  projects,
  opened,
  onOpen,
  onSearch,
  onManage,
  onCreate,
  onSwitch,
  pending,
}: {
  name: string;
  workspaceRoot: string;
  projects: ProjectListItem[];
  opened: number[];
  onOpen: (id: number) => void;
  onSearch: () => void;
  onManage: (section: "records" | "files" | "quick" | "manage") => void;
  onCreate: () => void;
  onSwitch: () => void;
  pending: boolean;
}) {
  const visits = useRecentProjects(workspaceRoot);
  const [filter, setFilter] = useState<Filter>("all");
  const [alpha, setAlpha] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (frame.current && viewport.current)
      return watchEdges(viewport.current, frame.current);
  }, []);
  const visitMap = useMemo(
    () => new Map(visits.map((visit) => [visit.projectId, visit])),
    [visits],
  );
  const openIds = useMemo(() => new Set(opened), [opened]);
  const rows = useMemo(() => {
    return selectHubProjects(projects, opened, filter, alpha, visitMap);
  }, [projects, opened, filter, alpha, visitMap]);
  const recent = projects.find((p) => p.id === visits[0]?.projectId);
  const openCount = projects.filter((project) =>
    openIds.has(project.id),
  ).length;
  const counts = {
    all: projects.length,
    open: openCount,
    closed: projects.length - openCount,
  };
  return (
    <main className="workspace-project-hub" aria-label="工作区首页">
      <header>
        <h1 aria-label={name}>
          <Button
            className="workspace-project-hub__identity"
            variant="ghost"
            aria-label="切换工作区"
            onClick={onSwitch}
          >
            <span className="truncate">{name}</span>
            <ChevronsUpDown size={15} />
          </Button>
        </h1>
        {recent && (
          <Button
            className="workspace-project-hub__resume"
            variant="secondary"
            onClick={() => onOpen(recent.id)}
          >
            <CornerUpLeft size={14} />
            <span className="truncate">继续 {recent.name}</span>
          </Button>
        )}
      </header>
      <Button
        className="workspace-project-hub__search"
        variant="secondary"
        onClick={onSearch}
      >
        <Search size={18} />
        <span>搜索项目、记录、会话和文件</span>
        <kbd>⌘ K</kbd>
      </Button>
      <div className="workspace-project-hub__toolbar">
        <SingleChoice
          ariaLabel="项目打开状态"
          appearance="underline"
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "all", label: <>全部项目 <span>{counts.all}</span></> },
            { value: "open", label: <>已打开 <span>{counts.open}</span></> },
            { value: "closed", label: <>未打开 <span>{counts.closed}</span></> },
          ]}
        />
        <Button
          className="workspace-project-hub__sort"
          variant="ghost"
          onClick={() => setAlpha(!alpha)}
        >
          {alpha ? (
            <ArrowDownAZ size={14} />
          ) : (
            <ArrowDownWideNarrow size={14} />
          )}{" "}
          {alpha ? "项目名称" : "最近访问"}
        </Button>
      </div>
      <div className="workspace-project-hub__bounds" ref={frame}>
        <div className="workspace-project-hub__scroll" ref={viewport}>
          <div>
            {rows.map((project) => {
              const visit = visitMap.get(project.id),
                isOpen = openIds.has(project.id);
              return (
                <LayoutButton variant="layout" size="layout"
                  className="workspace-project-hub__row"
                  key={project.id}
                  onClick={() => onOpen(project.id)}
                  aria-label={`${project.name}，${isOpen ? "已打开" : "未打开"}，打开项目`}
                >
                  <ProjectGlyph id={project.id} rootPath={project.rootPath} />
                  <span className="workspace-project-hub__name">
                    {project.name}
                  </span>
                  <span className="workspace-project-hub__context">
                    {visit?.content?.title || (project.openTodoCount > 0 ? `${project.openTodoCount} 项待办` : "")}
                  </span>
                  <span
                    className="workspace-project-hub__status"
                    data-open={isOpen}
                  >
                    <i />
                    {isOpen ? "已打开" : "未打开"}
                  </span>
                  <span className="workspace-project-hub__time">
                    <time
                      dateTime={
                        visit
                          ? new Date(visit.visitedAt).toISOString()
                          : project.updatedAt
                      }
                    >
                      {formatRecentTime(visit?.visitedAt ?? project.updatedAt)}
                    </time>
                    <span>
                      {isOpen ? "进入" : "打开"}
                      <ArrowRight size={13} />
                    </span>
                  </span>
                </LayoutButton>
              );
            })}
            {!rows.length && (
              <p className="workspace-project-hub__empty">暂无项目</p>
            )}
          </div>
        </div>
      </div>
      <footer>
        <div>
          <Button variant="ghost" onClick={() => onManage("quick")}><SquarePen size={15} />速记</Button>
          <Button variant="ghost" onClick={() => onManage("records")}><NotebookPen size={15} />工作区记录</Button>
          <Button variant="ghost" onClick={() => onManage("files")}><FolderOpen size={15} />文件</Button>
        </div>
        <div>
          <Button variant="ghost" onClick={() => onManage("manage")}><Settings2 size={15} />管理项目</Button>
          <Button variant="secondary" onClick={onCreate} disabled={pending}><Plus size={15} />创建项目</Button>
        </div>
      </footer>
    </main>
  );
}
