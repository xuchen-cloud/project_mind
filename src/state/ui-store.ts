import { create } from "zustand";
import {
  createJSONStorage,
  persist,
  type StateStorage,
} from "zustand/middleware";

export type SettingsSection =
  | "editor-appearance"
  | "updates"
  | "contacts"
  | "voice"
  | "ai-models"
  | "agent"
  | "dsh-assistant"
  | "scheduled-tasks"
  | "skills"
  | "ai-rewrite"
  | "external-connections";
export type PageWidthMode = "adaptive" | "narrow" | "wide" | "full";
export type WorkspaceSidebarTab = "projects" | "records";
export type ProjectSidebarTab = "records" | "files";
export type TodoRailTab = "unfinished" | "finished";
export type TodoRailMode = "floating" | "pinned";
export type TodoRailSortMode = "time" | "priority";
export type ProjectTodoViewMode = "workspace" | "current-project";

interface ProjectFileFilterState {
  query: string;
  tagId: number | null;
}

export const UI_STORE_STORAGE_KEY = "project-mind-ui";
export const NOTE_EDITOR_WIDTH_DEFAULT_PX = 880;
export const NOTE_EDITOR_WIDTH_MIN_PX = 720;
export const NOTE_EDITOR_WIDTH_MAX_PX = 1080;
export const PROJECT_SIDEBAR_WIDTH_MIN_PX = 260;
export const PROJECT_SIDEBAR_WIDTH_DEFAULT_PX = PROJECT_SIDEBAR_WIDTH_MIN_PX;
export const PROJECT_SIDEBAR_WIDTH_MAX_PX = 480;
export const PROJECT_SIDEBAR_COLLAPSED_WIDTH_PX = 34;
export const CONVERSATION_WIDTH_DEFAULT_PX = 346;
export const TODO_RAIL_WIDTH_MIN_PX = 280;
export const TODO_RAIL_WIDTH_DEFAULT_PX = TODO_RAIL_WIDTH_MIN_PX;
export const TODO_RAIL_WIDTH_MAX_PX = 560;
export const TODO_RAIL_COLLAPSED_WIDTH_PX = 34;
export const WORKSPACE_MAIN_CONTENT_MIN_WIDTH_PX = 640;
export const WORKSPACE_WINDOW_MIN_WIDTH_DEFAULT_PX =
  PROJECT_SIDEBAR_WIDTH_MIN_PX +
  WORKSPACE_MAIN_CONTENT_MIN_WIDTH_PX +
  TODO_RAIL_WIDTH_MIN_PX;
export const WORKSPACE_WINDOW_MIN_HEIGHT_PX = 760;
const fallbackUiStoreStorage = new Map<string, string>();

export function clampNoteEditorWidthPx(width: number) {
  return Math.min(
    NOTE_EDITOR_WIDTH_MAX_PX,
    Math.max(NOTE_EDITOR_WIDTH_MIN_PX, Math.round(width)),
  );
}

interface UiStoreState {
  createProjectOpen: boolean;
  settingsOpen: boolean;
  settingsSection: SettingsSection;
  settingsProjectId: number | null;
  projectComposer: "todo" | null;
  workspaceSidebarTab: WorkspaceSidebarTab;
  workspaceProjectQuery: string;
  projectSidebarTab: ProjectSidebarTab;
  projectFileFilters: Record<number, ProjectFileFilterState>;
  projectSidebarCollapsed: boolean;
  todoRailCollapsed: boolean;
  todoRailMode: TodoRailMode;
  todoRailTab: TodoRailTab;
  todoRailSortMode: TodoRailSortMode;
  projectTodoViewMode: ProjectTodoViewMode;
  openProjectIds: number[];
  projectRecentPaths: Record<number, string>;
  noteEditorWidthPx: number;
  pageWidthMode: PageWidthMode;
  conversationWidthPx: number;
  todoRailWidthPx: number;
  projectSidebarWidthPx: number;
}

interface UiStore extends UiStoreState {
  setCreateProjectOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setSettingsSection: (section: SettingsSection) => void;
  setSettingsProjectId: (projectId: number | null) => void;
  openSettings: (section?: SettingsSection, projectId?: number | null) => void;
  closeSettings: () => void;
  setProjectComposer: (value: "todo" | null) => void;
  setWorkspaceSidebarTab: (tab: WorkspaceSidebarTab) => void;
  setWorkspaceProjectQuery: (query: string) => void;
  setProjectSidebarTab: (tab: ProjectSidebarTab) => void;
  setProjectFileQuery: (projectId: number, query: string) => void;
  setProjectDocumentTagId: (projectId: number, tagId: number | null) => void;
  setProjectSidebarCollapsed: (collapsed: boolean) => void;
  setTodoRailCollapsed: (collapsed: boolean) => void;
  setTodoRailMode: (mode: TodoRailMode) => void;
  setTodoRailTab: (tab: TodoRailTab) => void;
  setTodoRailSortMode: (mode: TodoRailSortMode) => void;
  setProjectTodoViewMode: (mode: ProjectTodoViewMode) => void;
  setPageWidthMode: (width: PageWidthMode) => void;
  setConversationWidthPx: (width: number) => void;
  setTodoRailWidthPx: (width: number) => void;
  setProjectSidebarWidthPx: (width: number) => void;
  setNoteEditorWidthPx: (width: number) => void;
  resetNoteEditorWidthPx: () => void;
  openProjectTab: (projectId: number) => void;
  closeProjectTab: (projectId: number) => void;
  rememberProjectRoute: (projectId: number, path: string) => void;
  clearProjectRecentPaths: () => void;
  clearWorkspaceScopedUiState: () => void;
  toggleProjectSidebarCollapsed: () => void;
  toggleTodoRailCollapsed: () => void;
}

function sanitizeProjectRoute(path: string) {
  return path;
}

export function createUiStoreState(): UiStoreState {
  return {
    createProjectOpen: false,
    settingsOpen: false,
    settingsSection: "editor-appearance",
    settingsProjectId: null,
    projectComposer: null,
    workspaceSidebarTab: "projects",
    workspaceProjectQuery: "",
    projectSidebarTab: "records",
    projectFileFilters: {},
    projectSidebarCollapsed: false,
    todoRailCollapsed: false,
    todoRailMode: "floating",
    todoRailTab: "unfinished",
    todoRailSortMode: "time",
    projectTodoViewMode: "current-project",
    openProjectIds: [],
    projectRecentPaths: {},
    noteEditorWidthPx: NOTE_EDITOR_WIDTH_DEFAULT_PX,
    pageWidthMode: "adaptive",
    conversationWidthPx: CONVERSATION_WIDTH_DEFAULT_PX,
    todoRailWidthPx: TODO_RAIL_WIDTH_DEFAULT_PX,
    projectSidebarWidthPx: PROJECT_SIDEBAR_WIDTH_DEFAULT_PX,
  };
}

function createUiStorePersistStorage(): StateStorage {
  if (typeof window !== "undefined") {
    const browserStorage = window.localStorage as Partial<Storage> | undefined;

    if (
      browserStorage &&
      typeof browserStorage.getItem === "function" &&
      typeof browserStorage.setItem === "function" &&
      typeof browserStorage.removeItem === "function"
    ) {
      return browserStorage as Storage;
    }
  }

  return {
    getItem: (name) => fallbackUiStoreStorage.get(name) ?? null,
    setItem: (name, value) => {
      fallbackUiStoreStorage.set(name, value);
    },
    removeItem: (name) => {
      fallbackUiStoreStorage.delete(name);
    },
  };
}

export const uiStorePersistStorage = createJSONStorage<{
  noteEditorWidthPx: number;
  pageWidthMode?: PageWidthMode;
  overviewPageWidth?: "auto" | "wide" | "full";
  conversationWidthPx?: number;
  todoRailWidthPx: number;
  projectSidebarWidthPx: number;
  projectSidebarCollapsed?: boolean;
  todoRailCollapsed?: boolean;
  todoRailMode?: TodoRailMode;
  projectTodoViewMode?: ProjectTodoViewMode;
}>(createUiStorePersistStorage);

export const createUiStore = () =>
  create<UiStore>()(
    persist(
      (set) => ({
        ...createUiStoreState(),
        setCreateProjectOpen: (createProjectOpen) => set({ createProjectOpen }),
        setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
        setSettingsSection: (settingsSection) => set({ settingsSection }),
        setSettingsProjectId: () => set({ settingsProjectId: null }),
        openSettings: (settingsSection = "editor-appearance") =>
          set({ settingsOpen: true, settingsSection, settingsProjectId: null }),
        closeSettings: () => set({ settingsOpen: false, settingsProjectId: null }),
        setProjectComposer: (projectComposer) => set({ projectComposer }),
        setWorkspaceSidebarTab: (workspaceSidebarTab) => set({ workspaceSidebarTab }),
        setWorkspaceProjectQuery: (workspaceProjectQuery) => set({ workspaceProjectQuery }),
        setProjectSidebarTab: (projectSidebarTab) => set({ projectSidebarTab }),
        setProjectFileQuery: (projectId, query) =>
          set((state) => ({
            projectFileFilters: {
              ...state.projectFileFilters,
              [projectId]: {
                query,
                tagId: state.projectFileFilters[projectId]?.tagId ?? null,
              },
            },
          })),
        setProjectDocumentTagId: (projectId, tagId) =>
          set((state) => ({
            projectFileFilters: {
              ...state.projectFileFilters,
              [projectId]: {
                query: state.projectFileFilters[projectId]?.query ?? "",
                tagId,
              },
            },
          })),
        setProjectSidebarCollapsed: (projectSidebarCollapsed) => set({ projectSidebarCollapsed }),
        setTodoRailCollapsed: (todoRailCollapsed) => set({ todoRailCollapsed }),
        setTodoRailMode: (todoRailMode) => set({ todoRailMode }),
        setTodoRailTab: (todoRailTab) => set({ todoRailTab }),
        setTodoRailSortMode: (todoRailSortMode) => set({ todoRailSortMode }),
        setProjectTodoViewMode: (projectTodoViewMode) => set({ projectTodoViewMode }),
        setPageWidthMode: (pageWidthMode) => set({ pageWidthMode }),
        setConversationWidthPx: (width) =>
          set({ conversationWidthPx: Math.max(TODO_RAIL_WIDTH_MIN_PX, Math.min(TODO_RAIL_WIDTH_MAX_PX, Math.round(width))) }),
        setTodoRailWidthPx: (todoRailWidthPx) =>
          set({
            todoRailWidthPx: Math.max(
              TODO_RAIL_WIDTH_MIN_PX,
              Math.min(TODO_RAIL_WIDTH_MAX_PX, Math.round(todoRailWidthPx)),
            ),
          }),
        setProjectSidebarWidthPx: (projectSidebarWidthPx) =>
          set({
            projectSidebarWidthPx: Math.max(PROJECT_SIDEBAR_WIDTH_MIN_PX, Math.min(PROJECT_SIDEBAR_WIDTH_MAX_PX, Math.round(projectSidebarWidthPx))),
          }),
        setNoteEditorWidthPx: (width) =>
          set({
            noteEditorWidthPx: clampNoteEditorWidthPx(width),
          }),
        resetNoteEditorWidthPx: () =>
          set({
            noteEditorWidthPx: NOTE_EDITOR_WIDTH_DEFAULT_PX,
          }),
        openProjectTab: (projectId) =>
          set((state) => ({
            openProjectIds: state.openProjectIds.includes(projectId)
              ? state.openProjectIds
              : [...state.openProjectIds, projectId],
          })),
        closeProjectTab: (projectId) =>
          set((state) => ({
            openProjectIds: state.openProjectIds.filter((id) => id !== projectId),
          })),
        rememberProjectRoute: (projectId, path) =>
          set((state) => ({
            projectRecentPaths:
              state.projectRecentPaths[projectId] === sanitizeProjectRoute(path)
                ? state.projectRecentPaths
                : {
                    ...state.projectRecentPaths,
                    [projectId]: sanitizeProjectRoute(path),
                  },
          })),
        clearProjectRecentPaths: () => set({ projectRecentPaths: {} }),
        clearWorkspaceScopedUiState: () =>
          set({
            createProjectOpen: false,
            settingsOpen: false,
            settingsProjectId: null,
            projectComposer: null,
            openProjectIds: [],
            projectRecentPaths: {},
            projectFileFilters: {},
            workspaceProjectQuery: "",
          }),
        toggleProjectSidebarCollapsed: () =>
          set((state) => ({ projectSidebarCollapsed: !state.projectSidebarCollapsed })),
        toggleTodoRailCollapsed: () =>
          set((state) => ({ todoRailCollapsed: !state.todoRailCollapsed })),
      }),
      {
        name: UI_STORE_STORAGE_KEY,
        version: 2,
        storage: uiStorePersistStorage,
        migrate: (persistedState) => {
          const state = persistedState as
            | {
                noteEditorWidthPx?: number;
                pageWidthMode?: PageWidthMode;
                overviewPageWidth?: "auto" | "wide" | "full";
                todoRailWidthPx?: number;
                projectSidebarWidthPx?: number;
                projectSidebarCollapsed?: boolean;
                todoRailCollapsed?: boolean;
                todoRailMode?: TodoRailMode;
                projectTodoViewMode?: ProjectTodoViewMode;
              }
            | undefined;

          const legacyWidth = state?.overviewPageWidth;
          const pageWidthMode =
            state?.pageWidthMode ??
            (legacyWidth === "full"
              ? "full"
              : legacyWidth === "wide"
                ? "wide"
                : "adaptive");

          return {
            noteEditorWidthPx: state?.noteEditorWidthPx ?? NOTE_EDITOR_WIDTH_DEFAULT_PX,
            pageWidthMode,
            conversationWidthPx: CONVERSATION_WIDTH_DEFAULT_PX,
            todoRailWidthPx: state?.todoRailWidthPx ?? TODO_RAIL_WIDTH_DEFAULT_PX,
            projectSidebarWidthPx:
              state?.projectSidebarWidthPx ?? PROJECT_SIDEBAR_WIDTH_DEFAULT_PX,
            projectSidebarCollapsed: state?.projectSidebarCollapsed ?? false,
            todoRailCollapsed: state?.todoRailCollapsed ?? false,
            todoRailMode: state?.todoRailMode ?? "floating",
            projectTodoViewMode: state?.projectTodoViewMode ?? "current-project",
          };
        },
        partialize: (state) => ({
          noteEditorWidthPx: state.noteEditorWidthPx,
          pageWidthMode: state.pageWidthMode,
          conversationWidthPx: state.conversationWidthPx,
          todoRailWidthPx: state.todoRailWidthPx,
          projectSidebarWidthPx: state.projectSidebarWidthPx,
          projectSidebarCollapsed: state.projectSidebarCollapsed,
          todoRailCollapsed: state.todoRailCollapsed,
          todoRailMode: state.todoRailMode,
          projectTodoViewMode: state.projectTodoViewMode,
        }),
      },
    ),
  );

export const useUiStore = createUiStore();
