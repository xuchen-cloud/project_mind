import { create } from "zustand";
import type { ContentObject } from "../lib/project-content-layout";

type Visit = ContentObject & { visitedAt: number };
interface ProjectVisit {
  projectId: number;
  visitedAt: number;
  content?: ContentObject;
}

interface History {
  root: string | null;
  projects: ProjectVisit[];
  content: Record<string, Visit[]>;
}

const noProjects: ProjectVisit[] = [];
const noItems: Visit[] = [];
const emptyHistory = { root: null, projects: noProjects, content: {} };
const useHistory = create<History>(() => emptyHistory);

// Keep only in-session presentation metadata. A workspace change drops its history.
export function rememberVisit(root: string, projectId: number | null, content?: ContentObject) {
  const visitedAt = Date.now();
  useHistory.setState(state => {
    const previous: History = state.root === root ? state : emptyHistory;
    const key = String(projectId);
    const prior = previous.content[key] ?? noItems;
    const items = content
      ? [{ ...content, visitedAt }, ...prior.filter(item =>
        item.kind !== content.kind || item.id !== content.id)].slice(0, 30)
      : prior;
    const projects = projectId === null ? previous.projects : [
      { projectId, visitedAt, content: items[0] },
      ...previous.projects.filter(item => item.projectId !== projectId),
    ];
    return { root, projects, content: { ...previous.content, [key]: items } };
  });
}

export function useRecentProjects(root: string) {
  return useHistory(state => state.root === root ? state.projects : noProjects);
}

export function useRecentContent(root: string, projectId: number | null) {
  return useHistory(state => state.root === root ? state.content[String(projectId)] ?? noItems : noItems);
}
