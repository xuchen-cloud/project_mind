import { Button as LayoutButton } from "../../ui/shadcn/button";
import { Input as LayoutInput } from "../../ui/shadcn/input";
import { isProjectDocument, PROJECT_DOCUMENT_FILTER } from "../../lib/project-document";
import { fileRelativePath, fileParentPath, matchesFileFilter } from "../home/file-view-state";
import type { FileBrowserScope } from "../../lib/file-types";
import { projectFilePathMatches } from "../../lib/project-file-navigation";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../../lib/queryKeys";
import { FileContextMenuPanel } from "../document/FileContextMenuPanel";
import { useFileDefaultOpen } from "../document/useFileDefaultOpen";
import { fileSelectionData, useFileSelection, type FileSelectionItem } from "../home/useFileSelection";
import { useNavigationTrash, type NavigationTrashResult } from "../home/useNavigationTrash";
import type { AgentWorkspaceBinding } from "../../lib/agent-types";
import { RecordIcon } from "../icons/ContentTypeIcon";
import "../tags/entity-tags.css";
import { HomeSidebarList } from "../home/HomeSidebarList";
import { useContentOwnerMoveDialog } from "../shared/ContentOwnerMoveDialog";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  ChevronLeft,
  ExternalLink,
  FilePlus2,
  FolderKanban,
  FolderOpen,
  FolderInput,
  Mic,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
} from "lucide-react";

import type { DocumentRecord, DocumentTagRecord, TagColorKey, WorkspaceStatusSnapshot } from "../../lib/types";
import { useDocumentMutations } from "../../hooks/useDocumentMutations";
import { useDocumentImportFlow } from "../../hooks/useDocumentImportFlow";
import { FileDropSurface } from "../document/FileDropSurface";
import { desktopApi } from "../../services/desktopApi";
import { useFeedbackStore } from "../../state/feedback-store";
import {
  PROJECT_SIDEBAR_WIDTH_MAX_PX,
  PROJECT_SIDEBAR_WIDTH_MIN_PX,
  useUiStore,
} from "../../state/ui-store";
import {
  ActionContextMenu,
  IconButton,
  ListPinIndicator,
  ResizeHandle,
  SearchField,
  SidebarFilters,
  SidebarTabs,
  StatusBadge,
} from "../../ui/components";
import { recordPinScope, useListPins } from "../../state/list-pins-store";
import { sortPinnedByUpdatedAt } from "../../lib/list-order";
import { cn } from "../../ui/lib/cn";
import { HomeEmptyState } from "../home/HomeEmptyState";
import { DocumentImportTagDialog } from "../document/DocumentImportTagDialog";
import { FileIcon } from "../document/FileIcon";
import { DocumentContextTags } from "../document/DocumentContextTags";
import {
  DocumentContextMenuAction,
  DocumentVersionDropdown,
  canRenameDocument,
  handleRenameKeyDown,
  isInteractiveTarget,
  stopPropagation,
  useDocumentPreview,
} from "../document/DocumentSharedComponents";

export interface ProjectSidebarRecordItem {
  id: number;
  projectId?: number;
  isVoice?: boolean;
  title?: string | null;
  typeLabel: string;
  contentMarkdown: string;
  contentHtml?: string;
  defaultCodeLanguage?: string | null;
  tags: Array<{ id: number; label: string; colorKey: TagColorKey }>;
  updatedAt: string;
}

export interface ProjectSidebarDocumentItem {
  id: number;
  projectId: number | null;
  name: string;
  baseName: string;
  mimeType: string;
  managedPath: string;
  originalPath: string;
  historyDirPath: string;
  isStarred: boolean;
  currentVersionNumber: number;
  versionCount: number;
  health: DocumentRecord["health"];
  tags: Array<{ id: number; label: string; colorKey: TagColorKey }>;
}

export interface ProjectFileMenuControls {
  documents?: ProjectSidebarDocumentItem[];
  filter?: { query: string; tagId: number | null };
  openContextMenu: (document: ProjectSidebarDocumentItem, x: number, y: number) => void;
  renderRenameInput: (relativePath: string) => ReactNode;
  busy?: boolean;
  renaming?: boolean;
}

interface ProjectSidebarBaseProps {
  fileBinding?: AgentWorkspaceBinding;
  filesOnly?: boolean;
  fileHeaderActions?: ReactNode;
  fileContent?: ReactNode | ((controls: ProjectFileMenuControls) => ReactNode);
  fileFilter?: { query: string; tagId: number | null };
  records?: ProjectSidebarRecordItem[];
  documents?: ProjectSidebarDocumentItem[];
  activeRecordId?: number | null;
  activeFileId?: number | null;
  recordQuery?: string;
  onRecordQueryChange?: (value: string) => void;
  activeRecordTagId?: number | null;
  resident?: boolean;
  onActiveRecordTagIdChange?: (tagId: number | null) => void;
  onOpenProject: () => void;
  onOpenRecord?: (recordId: number) => void;
  onFocusRecord?: (recordId: number) => void;
  onCreateRecord?: () => void;
  onCreateVoiceRecord?: () => void;
  creatingVoiceRecord?: boolean;
  onRenameRecord?: (record: ProjectSidebarRecordItem, title: string) => Promise<unknown> | unknown;
  onDeleteRecord?: (record: ProjectSidebarRecordItem) => Promise<unknown> | unknown;
  onOpenDocument?: (document: ProjectSidebarDocumentItem) => void;
}

type ProjectSidebarProps = ProjectSidebarBaseProps & ({ project: {
    id: number;
    name: string;
    kind?: "normal";
    rootPath: string;
    isArchived?: boolean;
  }; fileScope?: never } | { filesOnly: true; fileScope: FileBrowserScope; project?: never });

interface ContextMenuState {
  documentId: number;
  document: ProjectSidebarDocumentItem;
  listed: boolean;
  openDefault: () => Promise<void>;
  items: FileSelectionItem[];
  trash: () => Promise<NavigationTrashResult | undefined>;
  x: number;
  y: number;
}

interface RecordContextMenuState {
  recordId: number;
  x: number;
  y: number;
}

const PROJECT_SIDEBAR_TABS = [
  { value: "records", label: "记录" },
  { value: "files", label: "文件" },
] as const;

export function ProjectSidebar({
  fileBinding,
  filesOnly = false,
  fileHeaderActions,
  fileContent,
  fileFilter,
  project,
  fileScope,
  records: explicitRecords,
  documents = [],
  activeRecordId,
  activeFileId,
  recordQuery: recordQueryProp,
  onRecordQueryChange,
  activeRecordTagId: activeRecordTagIdProp,
  resident = false,
  onActiveRecordTagIdChange,
  onOpenProject,
  onOpenRecord,
  onFocusRecord,
  onCreateRecord,
  onCreateVoiceRecord,
  creatingVoiceRecord = false,
  onRenameRecord,
  onDeleteRecord,
  onOpenDocument,
}: ProjectSidebarProps) {
  const {
    projectSidebarCollapsed,
    projectSidebarWidthPx,
    toggleProjectSidebarCollapsed,
    setProjectSidebarWidthPx,
    projectSidebarTab: storedActiveTab,
    setProjectSidebarTab: setActiveTab,
    projectFileFilters,
    setProjectFileQuery,
    setProjectDocumentTagId,
  } = useUiStore();
  const owner = fileScope ?? { projectId: project!.id, rootPath: project!.rootPath, name: project!.name };
  const ownerId = owner.projectId;
  const [workspaceFileQuery, setWorkspaceFileQuery] = useState("");
  const [workspaceFileTagId, setWorkspaceFileTagId] = useState<number | null>(null);
  const activeTab = filesOnly ? "files" : storedActiveTab;
  const { pushToast } = useFeedbackStore();
  const queryClient = useQueryClient();
  const moveWorkspaceRoot = fileScope?.workspaceRoot ?? queryClient.getQueryData<WorkspaceStatusSnapshot>(queryKeys.workspaceStatus)?.currentWorkspace?.rootPath;
  const workspaceRoot = moveWorkspaceRoot ?? owner.rootPath;
  const { canMove, openMove, moveDialog } = useContentOwnerMoveDialog(moveWorkspaceRoot, ownerId);
  const captureDefaultOpen = useFileDefaultOpen(workspaceRoot, ownerId);
  const { pinnedIds, isPinned, togglePin } = useListPins(workspaceRoot, recordPinScope(ownerId));
  const refreshDirectory = () => queryClient.invalidateQueries({
    queryKey: queryKeys.projectDirectory(owner.rootPath, ownerId, "", 0).slice(0, 3),
  });
  const {
    documentMetaMutation,
    documentAddVersionMutation,
  } = useDocumentMutations();
  const {
    projectTags,
    projectTagSettingsQuery,
    pendingImportPaths,
    pendingImportTagIds,
    requestImportPaths,
    setPendingImportTagIds,
    closeImportTagDialog,
    confirmImportTagDialog,
  } = useDocumentImportFlow({
    projectId: ownerId,
    workspaceRoot: fileScope?.workspaceRoot,
    resident,
  });

  const records = explicitRecords ?? [];
  const currentRecordId = activeRecordId;
  const openRecord = onOpenRecord ?? (() => undefined);

  // UI State
  const openPreview = useDocumentPreview();
  const [localRecordQuery, setLocalRecordQuery] = useState("");
  const [localActiveRecordTagId, setLocalActiveRecordTagId] = useState<number | null>(null);
  const fileQuery = fileFilter?.query ?? (ownerId === null ? workspaceFileQuery : projectFileFilters[ownerId]?.query) ?? "";
  const documentTagId = fileFilter ? fileFilter.tagId : (ownerId === null ? workspaceFileTagId : projectFileFilters[ownerId]?.tagId) ?? null;
  const setFileQuery = (query: string) => ownerId === null ? setWorkspaceFileQuery(query) : setProjectFileQuery(ownerId, query);
  const setDocumentTagId = (tagId: number | null) => ownerId === null ? setWorkspaceFileTagId(tagId) : setProjectDocumentTagId(ownerId, tagId);

  // Document editing state
  const [editingDocument, setEditingDocument] = useState<ProjectSidebarDocumentItem | null>(null);
  const editingDocumentId = editingDocument?.id ?? null;
  const [nameDraft, setNameDraft] = useState("");
  const [pendingTagIdsByDocumentId, setPendingTagIdsByDocumentId] = useState<Record<number, number[]>>({});
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [recordContextMenu, setRecordContextMenu] = useState<RecordContextMenuState | null>(null);
  const [editingRecordId, setEditingRecordId] = useState<number | null>(null);
  const [recordTitleDraft, setRecordTitleDraft] = useState("");

  const recordQuery = recordQueryProp ?? localRecordQuery;
  const setRecordQuery = onRecordQueryChange ?? setLocalRecordQuery;
  const selectedRecordTagId = activeRecordTagIdProp ?? localActiveRecordTagId;
  const setSelectedRecordTagId =
    onActiveRecordTagIdChange ?? setLocalActiveRecordTagId;

  const openTimerRef = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileSelection = useFileSelection(JSON.stringify([workspaceRoot, ownerId, owner.rootPath,
    !!fileContent, fileBinding?.workspaceId, fileBinding?.generation]), rootRef);
  const navigationTrash = useNavigationTrash({ workspaceRoot, projectId: ownerId, rootPath: owner.rootPath, binding: fileBinding });
  const selectionItem = (document: ProjectSidebarDocumentItem): FileSelectionItem => {
    const prefix = owner.rootPath.replaceAll("\\", "/").replace(/\/$/, "") + "/";
    const path = document.managedPath.replaceAll("\\", "/");
    return { key: JSON.stringify([document.id, path]), kind: "file", fileId: document.id,
      relativePath: path.startsWith(prefix) ? path.slice(prefix.length) : "" };
  };
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const projectTagLookup = useMemo(
    () =>
      new Map(
        projectTags.map((tag) => [
          tag.id,
          {
            id: tag.id,
            label: tag.label,
            colorKey: tag.colorKey,
          },
        ]),
      ),
    [projectTags],
  );

  const recordTagOptions = useMemo(() => {
    const map = new Map<number, { id: number; label: string; colorKey: TagColorKey; count: number }>();

    for (const record of records) {
      for (const tag of record.tags) {
        const current = map.get(tag.id);
        map.set(tag.id, { ...tag, count: (current?.count ?? 0) + 1 });
      }
    }

    return Array.from(map.values()).sort((left, right) =>
      left.label.localeCompare(right.label, "zh-Hans-CN"),
    );
  }, [records]);

  const documentTagOptions = useMemo(() => {
    const map = new Map<number, { id: number; label: string; colorKey: TagColorKey; count: number }>();

    for (const document of documents.filter(document => isProjectDocument(document.name))) {
      for (const tag of document.tags) {
        const current = map.get(tag.id);
        map.set(tag.id, { ...tag, count: (current?.count ?? 0) + 1 });
      }
    }

    return Array.from(map.values()).sort((left, right) =>
      left.label.localeCompare(right.label, "zh-Hans-CN"),
    );
  }, [documents]);

  // Sort documents: starred first, then by updated date
  const sortedDocuments = useMemo(
    () =>
      documents.filter(document => isProjectDocument(document.name)).sort((left, right) => {
        if (left.isStarred !== right.isStarred) {
          return Number(right.isStarred) - Number(left.isStarred);
        }
        // Assuming documents have updatedAt - if not available, keep original order
        return 0;
      }),
    [documents],
  );

  const effectiveDocumentTagsById = useMemo(
    () =>
      new Map(
        sortedDocuments.map((document) => [
          document.id,
          buildEffectiveDocumentTags(document, pendingTagIdsByDocumentId[document.id], projectTagLookup),
        ]),
      ),
    [sortedDocuments, projectTagLookup, pendingTagIdsByDocumentId],
  );

  const normalizedRecordQuery = recordQuery.trim().toLowerCase();
  const filteredRecords = sortPinnedByUpdatedAt(records.filter((record) => {
    const matchesQuery =
      !normalizedRecordQuery ||
      (record.title ?? "").toLowerCase().includes(normalizedRecordQuery) ||
      record.typeLabel.toLowerCase().includes(normalizedRecordQuery) ||
      record.contentMarkdown.toLowerCase().includes(normalizedRecordQuery) ||
      record.tags.some((tag) => tag.label.toLowerCase().includes(normalizedRecordQuery));
    const matchesTag =
      selectedRecordTagId === null || record.tags.some((tag) => tag.id === selectedRecordTagId);
    return matchesQuery && matchesTag;
  }), pinnedIds);

  async function pickAndImportFiles() {
    const sourcePaths = await desktopApi.pickFiles({ title: `选择文件 · ${owner.rootPath}`, filters: [PROJECT_DOCUMENT_FILTER] });
    if (sourcePaths.length > 0) await handleImportPaths(sourcePaths);
  }

  const normalizedFileQuery = fileQuery.trim().toLowerCase();
  const filteredDocuments = sortedDocuments.filter(document => matchesFileFilter(document.name, fileRelativePath(document.managedPath, owner.rootPath), effectiveDocumentTagsById.get(document.id) ?? document.tags, { query: fileQuery, tagId: documentTagId }));
  const seenNames = new Set<string>(); const duplicateNames = new Set<string>();
  for (const document of sortedDocuments) { if (seenNames.has(document.name)) duplicateNames.add(document.name); seenNames.add(document.name); }

  useEffect(() => {
    if (fileContent || activeFileId == null) return;
    Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-file-selection-id]") ?? []).find(row => row.dataset.fileSelectionId === String(activeFileId))?.scrollIntoView?.({ block: "nearest" });
  }, [fileContent, activeFileId, fileQuery, documentTagId]);

  const contextMenuDocument = contextMenu
    ? sortedDocuments.find((document) => document.id === contextMenu.documentId) ?? contextMenu.document
    : null;
  const contextMenuRecord = recordContextMenu
    ? records.find((record) => record.id === recordContextMenu.recordId) ?? null
    : null;

  // Cleanup timer on unmount
  useEffect(
    () => () => {
      if (openTimerRef.current !== null) {
        window.clearTimeout(openTimerRef.current);
      }
    },
    [],
  );

  // Close context menu on outside click or Escape
  useEffect(() => {
    if (!contextMenu) {
      return undefined;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) {
        setContextMenu(null);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setContextMenu(null);
      }
    };

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [contextMenu]);

  // Sync pending tags with actual document tags
  useEffect(() => {
    setPendingTagIdsByDocumentId((current) => {
      const next: Record<number, number[]> = {};
      let changed = false;

      for (const [documentIdText, tagIds] of Object.entries(current)) {
        const documentId = Number(documentIdText);
        const actualTagIds =
          sortedDocuments.find((document) => document.id === documentId)?.tags.map((tag) => tag.id) ?? null;
        if (!actualTagIds) {
          changed = true;
          continue;
        }
        if (sameNumberArray(actualTagIds, tagIds)) {
          changed = true;
          continue;
        }
        next[documentId] = tagIds;
      }

      return changed ? next : current;
    });
  }, [sortedDocuments]);

  // Close context menu if document is removed
  useEffect(() => {
    if (contextMenu?.listed && !sortedDocuments.some((document) => document.id === contextMenu.documentId)) {
      setContextMenu(null);
    }
  }, [contextMenu, sortedDocuments]);

  useEffect(() => {
    if (!fileContent && contextMenu && contextMenu.items.some(item => !fileSelection.selected.has(item.key))) setContextMenu(null);
  }, [contextMenu, fileSelection.selected, fileContent]);

  useEffect(() => { setContextMenu(null); }, [workspaceRoot, ownerId, owner.rootPath, !!fileContent, fileBinding?.workspaceId, fileBinding?.generation]);

  // Document operation handlers
  const runDesktopAction = async (action: Promise<unknown>, title: string, detail?: string) => {
    try {
      await action;
    } catch (error) {
      pushToast({
        tone: "error",
        title,
        detail: detail ?? String(error),
      });
    }
  };

  const clearPendingOpen = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  };

  const handleImportPaths = useCallback(async (paths: string[]) => {
    await requestImportPaths(paths);
  }, [requestImportPaths]);

  const openDocument = (document: ProjectSidebarDocumentItem) => {
    if (openPreview(document)) return;
    if (document.health === "missing") {
      pushToast({
        tone: "error",
        title: "文件已失效",
        detail: "当前文件路径已失效，请重新导入该文件。",
      });
      return;
    }

    void runDesktopAction(desktopApi.openFile(document.managedPath), "打开文件失败", document.managedPath);
  };

  const openDocumentLocation = (document: ProjectSidebarDocumentItem) => {
    if (document.health === "missing") {
      return;
    }

    void runDesktopAction(
      desktopApi.revealInExplorer(document.managedPath),
      "打开文件所在位置失败",
      document.managedPath,
    );
  };

  const versionActionGeneration = useRef(0);
  useEffect(() => {
    versionActionGeneration.current += 1;
    return () => { versionActionGeneration.current += 1; };
  }, [ownerId, owner.rootPath, resident]);

  const addDocumentVersionAndOpen = async (document: ProjectSidebarDocumentItem) => {
    if (document.health === "missing") {
      return;
    }

    const actionGeneration = versionActionGeneration.current;
    try {
      const result = await documentAddVersionMutation.mutateAsync({
        documentId: document.id,
        projectId: document.projectId,
        managedPath: document.managedPath,
        expectedVersionNumber: document.currentVersionNumber,
      });
      if (!result || actionGeneration !== versionActionGeneration.current) return;
      if (openPreview(document, result.receipt.versionNumber)) return;
      if (!result.versionPath) {
        pushToast({ tone: "info", title: `v${result.receipt.versionNumber} 已登记`, detail: "版本已保存，请刷新文件列表后打开。" });
        return;
      }
      await runDesktopAction(desktopApi.openFile(result.versionPath), "打开文件失败", result.versionPath);
    } catch {
      return;
    }
  };

  const deleteSelection = (menu: ContextMenuState) => {
    setContextMenu(null);
    void menu.trash().then(result => {
      if (result) fileSelection.remove(result.succeeded.map(item => item.relativePath));
    });
  };

  const beginRenameRecord = (record: ProjectSidebarRecordItem) => {
    setRecordContextMenu(null);
    setEditingRecordId(record.id);
    setRecordTitleDraft(record.title ?? "");
  };

  const cancelRenameRecord = () => {
    setEditingRecordId(null);
    setRecordTitleDraft("");
  };

  const commitRenameRecord = (record: ProjectSidebarRecordItem) => {
    const nextTitle = recordTitleDraft.trim();
    cancelRenameRecord();
    if (nextTitle === (record.title ?? "")) {
      return;
    }
    void onRenameRecord?.(record, nextTitle);
  };

  const beginRename = (document: ProjectSidebarDocumentItem) => {
    if (!canRenameDocument(document as DocumentRecord)) {
      return;
    }
    clearPendingOpen();
    setEditingDocument(document);
    setNameDraft(document.baseName);
  };

  const cancelRename = () => {
    setEditingDocument(null);
    setNameDraft("");
  };

  const commitRename = (document: ProjectSidebarDocumentItem) => {
    const nextBaseName = nameDraft.trim();
    setEditingDocument(null);
    setNameDraft("");

    if (!nextBaseName || nextBaseName === document.baseName) {
      return;
    }

    documentMetaMutation.mutate({
      documentId: document.id,
      baseName: nextBaseName,
    }, { onSuccess: refreshDirectory });
  };

  const handleDocumentClick = (document: ProjectSidebarDocumentItem, event: MouseEvent<HTMLElement>) => {
    if (editingDocumentId === document.id) {
      return;
    }

    // Check if clicking on specific interactive elements that should prevent opening
    const target = event.target as HTMLElement;

    // Allow clicking anywhere except:
    // 1. Input elements (rename input)
    // 2. Elements with data-document-interactive that are buttons or clickable (version dropdown, etc)
    const isInput = target.tagName === 'INPUT';
    const isInteractiveButton = target.closest('[data-document-interactive="true"]')?.tagName === 'BUTTON';

    if (isInput || isInteractiveButton) {
      return;
    }

    clearPendingOpen();
    if (fileSelection.onClick(selectionItem(document), event)) { event.preventDefault(); return; }
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      if (onOpenDocument) {
        if (!openPreview(document)) onOpenDocument(document);
      } else {
        openDocument(document);
      }
    }, 180);
  };

  const handleDocumentMouseDownCapture = (document: ProjectSidebarDocumentItem, event: MouseEvent<HTMLElement>) => {
    if (!isInteractiveTarget(event.target)) fileSelection.onMouseDown(selectionItem(document), event);
    if (editingDocumentId === document.id || event.button !== 2 || isInteractiveTarget(event.target)) {
      return;
    }

    clearPendingOpen();
    event.preventDefault();
  };

  const openContextMenu = (document: ProjectSidebarDocumentItem, x: number, y: number, event?: MouseEvent<HTMLElement>) => {
    clearPendingOpen();
    const item = selectionItem(document);
    const items = fileContent ? [item] : fileSelection.onContextMenu(item, event);
    if (!items) return;
    setContextMenu({ documentId: document.id, document, listed: sortedDocuments.some(item => item.id === document.id),
      openDefault: captureDefaultOpen(document.id), items, trash: navigationTrash.capture(items), x, y });
  };

  const handleDocumentKeyDown = (document: ProjectSidebarDocumentItem, event: KeyboardEvent<HTMLElement>) => {
    if (editingDocumentId === document.id || isInteractiveTarget(event.target)) {
      return;
    }

    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      openContextMenu(document, rect.left + 12, rect.bottom + 6);
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      clearPendingOpen();
      if (fileSelection.onClick(selectionItem(document), event)) return;
      if (onOpenDocument) {
        if (!openPreview(document)) onOpenDocument(document);
      } else {
        openDocument(document);
      }
    }
  };

  const updateDocumentTags = (document: ProjectSidebarDocumentItem, nextTagIds: number[]) => {
    const currentTagIds = (effectiveDocumentTagsById.get(document.id) ?? document.tags).map((tag) => tag.id);
    setPendingTagIdsByDocumentId((current) => ({
      ...current,
      [document.id]: nextTagIds,
    }));

    documentMetaMutation.mutate(
      {
        documentId: document.id,
        tagIds: nextTagIds,
      },
      {
        onError: () => {
          setPendingTagIdsByDocumentId((current) => ({
            ...current,
            [document.id]: currentTagIds,
          }));
        },
      },
    );
  };

  const toggleDocumentStar = (document: ProjectSidebarDocumentItem) => {
    documentMetaMutation.mutate({
      documentId: document.id,
      isStarred: !document.isStarred,
    });
  };

  // Resize handler
  if (projectSidebarCollapsed && !filesOnly) {
    return (
      <aside className="sidebar-dock sidebar-dock--left" aria-label="项目导航侧边栏">
        <LayoutButton variant="layout" size="layout"
          type="button"
          title={`展开项目侧边栏\n${project!.name}\n${owner.rootPath}`}
          aria-label="展开项目侧边栏"
          className="sidebar-dock__surface sidebar-dock__surface--icon-only"
          onClick={toggleProjectSidebarCollapsed}
        >
          <span className="sidebar-dock__icon">
            <FolderKanban size={16} />
          </span>
        </LayoutButton>
      </aside>
    );
  }

  return (
    <aside
      ref={rootRef}
      data-file-drop-sidebar
      data-files-only={filesOnly || undefined}
      className={cn(
        "relative flex h-full shrink-0 flex-col border-r border-border bg-[color-mix(in_srgb,var(--color-bg-subtle)_88%,var(--color-bg))]",
      )}
      style={{
        width: filesOnly ? "100%" : `${projectSidebarWidthPx}px`,
      }}
      aria-label={filesOnly ? (ownerId === null ? "工作区文件" : "项目文件") : "项目导航侧边栏"}
    >
      {activeTab === "files" && !project?.isArchived ? <FileDropSurface key={fileContent ? "tree" : "flat"}
        workspaceRoot={moveWorkspaceRoot} binding={fileBinding} fileRootPath={owner.rootPath} projectId={ownerId} elementRef={rootRef} /> : null}
      {!filesOnly ? <>
      <ResizeHandle
        label="调整项目侧边栏宽度"
        edge="right"
        value={projectSidebarWidthPx}
        min={PROJECT_SIDEBAR_WIDTH_MIN_PX}
        max={PROJECT_SIDEBAR_WIDTH_MAX_PX}
        onChange={setProjectSidebarWidthPx}
        className="right-0"
      />
      <div className="relative border-b border-border px-3 py-3">
        <LayoutButton variant="layout" size="layout"
          type="button"
          title={`${project!.name}\n${owner.rootPath}`}
          className={cn(
            "rounded-[var(--radius-8)] border border-transparent text-text transition-colors hover:border-border hover:bg-bg",
            "flex w-full items-center gap-3 px-3 py-2.5 pr-12 text-left",
          )}
          onClick={onOpenProject}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-8)] bg-bg text-text-muted">
            <FolderKanban size={16} />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-title font-medium">{project!.name}</span>
            <span className="mt-1 flex items-center gap-2">
              <StatusBadge tone="neutral">{project!.isArchived ? "archived" : "overview"}</StatusBadge>
            </span>
          </span>
        </LayoutButton>
        <IconButton
          type="button"
          size="sm"
          variant="secondary"
          className="absolute right-3 top-3"
          aria-label="收起项目侧边栏"
          onClick={toggleProjectSidebarCollapsed}
        >
          <ChevronLeft size={14} />
        </IconButton>
      </div>
      </> : null}

      {filesOnly ? <div className="home-side__heading project-files__heading"><h2>文件</h2><div className="home-side__heading-actions">
        {fileHeaderActions}
        <LayoutButton variant="layout" size="layout" type="button" aria-label="导入文件" title="导入文件" onClick={() => void pickAndImportFiles()}><Plus size={16} /></LayoutButton>
      </div></div> : null}

      <div className="flex min-h-0 flex-1 flex-col px-3 py-3">
        <div className="flex min-h-0 flex-1 flex-col gap-3">
            {(!filesOnly || !fileFilter) ? <div className="grid shrink-0 gap-3">
              {!filesOnly ? <SidebarTabs
                ariaLabel="项目侧边栏视图"
                value={activeTab}
                options={PROJECT_SIDEBAR_TABS}
                onValueChange={setActiveTab}
              /> : null}
              <div className="flex items-center gap-2">
                {!fileFilter ? <SearchField
                  aria-label={activeTab === "records" ? "搜索记录" : "搜索文件"}
                  placeholder={activeTab === "records" ? "搜索记录或标签" : "搜索文件或标签"}
                  value={activeTab === "records" ? recordQuery : fileQuery}
                  onChange={(event) =>
                    activeTab === "records"
                      ? setRecordQuery(event.target.value)
                      : setFileQuery(event.target.value)
                  }
                  className="flex-1"
                /> : null}
                {activeTab === "records" && onCreateVoiceRecord ? (
                  <IconButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label="新增语音记录"
                    title="新增语音记录"
                    disabled={creatingVoiceRecord}
                    onClick={onCreateVoiceRecord}
                  >
                    <Mic size={14} />
                  </IconButton>
                ) : null}
                {activeTab === "records" ? (
                  <IconButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label="新增记录"
                    onClick={() => onCreateRecord?.()}
                  >
                    <RecordIcon size={14} />
                  </IconButton>
                ) : null}
                {activeTab === "files" && !filesOnly ? (
                  <IconButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label="导入文件"
                    onClick={() => void pickAndImportFiles()}
                  >
                    <FilePlus2 size={14} />
                  </IconButton>
                ) : null}
              </div>
              {!fileFilter && (activeTab === "records" ? recordTagOptions : documentTagOptions).length > 0 ? (
                <SidebarFilters
                  ariaLabel={
                    activeTab === "records"
                      ? "Project Record 标签筛选"
                      : "Project File 标签筛选"
                  }
                  value={activeTab === "records" ? selectedRecordTagId : documentTagId}
                  options={(activeTab === "records"
                    ? recordTagOptions
                    : documentTagOptions
                  ).map((tag) => ({ value: tag.id, label: tag.label }))}
                  onValueChange={(tagId) =>
                    activeTab === "records"
                      ? setSelectedRecordTagId(tagId)
                      : setDocumentTagId(tagId)
                  }
                />
              ) : null}
            </div> : null}

            {(typeof fileContent === "function" ? fileContent({
              documents: sortedDocuments.map(document => ({ ...document, tags: effectiveDocumentTagsById.get(document.id) ?? document.tags })),
              filter: { query: fileQuery, tagId: documentTagId },
              busy: navigationTrash.busy,
              renaming: editingDocument !== null,
              openContextMenu,
              renderRenameInput: relativePath => editingDocument && projectFilePathMatches(editingDocument.managedPath, owner.rootPath, relativePath) ? (
                <LayoutInput data-appearance="layout" autoFocus aria-label={`重命名 ${editingDocument.name}`} data-document-interactive="true"
                  className="inline-object-input h-6 min-w-0 flex-1 px-1.5 text-[12px] leading-4 text-text outline-none"
                  value={nameDraft} onChange={event => setNameDraft(event.target.value)}
                  onBlur={() => commitRename(editingDocument)}
                  onKeyDown={event => { event.stopPropagation(); handleRenameKeyDown(editingDocument as DocumentRecord, event, cancelRename, commitRename); }} />
              ) : null,
            }) : fileContent) ?? <HomeSidebarList fileDropArea={activeTab === "files"} label={activeTab === "records" ? "侧栏记录列表" : ownerId === null ? "工作区文件列表" : "项目文件列表"} searchKey={`${activeTab}:${recordQuery}:${fileQuery}:${documentTagId}`}>
              {activeTab === "records" ? (
                <div className="grid gap-1.5">
                {filteredRecords.length > 0 ? (
                  filteredRecords.map((record) => {
                    const isEditingRecord = editingRecordId === record.id;
                    const isRecordContextOpen = recordContextMenu?.recordId === record.id;

                    return (
                    <LayoutButton variant="layout" size="layout"
                      key={record.id}
                      type="button"
                      className={cn(
                        "flex min-w-0 items-start gap-2 rounded-[var(--radius-8)] border px-3 py-2.5 text-left transition-colors",
                        isRecordContextOpen
                          ? "border-border-strong bg-[color-mix(in_srgb,var(--color-bg-subtle)_88%,var(--color-bg))]"
                          : record.id === currentRecordId
                          ? "border-[color-mix(in_srgb,var(--color-accent)_22%,var(--color-border))] bg-[color-mix(in_srgb,var(--color-accent)_10%,var(--color-bg))]"
                          : "border-transparent hover:border-border hover:bg-bg",
                      )}
                      onClick={() => {
                        if (!isEditingRecord) {
                          openRecord(record.id);
                        }
                      }}
                      onDoubleClick={(event) => {
                        if (isEditingRecord) {
                          return;
                        }

                        event.preventDefault();
                        onFocusRecord?.(record.id);
                      }}
                      onKeyDown={event => {
                        if (isEditingRecord || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
                        event.preventDefault();
                        const rect = event.currentTarget.getBoundingClientRect();
                        setRecordContextMenu({ recordId: record.id, x: rect.left + 12, y: rect.bottom + 6 });
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        if (isEditingRecord) {
                          return;
                        }
                        setRecordContextMenu({
                          recordId: record.id,
                          x: event.clientX,
                          y: event.clientY,
                        });
                      }}
                    >
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-6)] bg-bg text-text-soft">
                        <RecordIcon size={15} isVoice={record.isVoice} aria-label={record.isVoice ? "语音记录" : undefined} />
                      </span>
                      <span className="min-w-0 flex-1">
                        {isEditingRecord ? (
                          <LayoutInput data-appearance="layout"
                            autoFocus
                            value={recordTitleDraft}
                            placeholder="未命名记录"
                            className="inline-object-input h-6 min-w-0 w-full px-1.5 text-body font-medium text-text outline-none"
                            onChange={(event) => setRecordTitleDraft(event.target.value)}
                            onClick={(event) => event.stopPropagation()}
                            onBlur={() => commitRenameRecord(record)}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") {
                                event.preventDefault();
                                cancelRenameRecord();
                              } else if (event.key === "Enter") {
                                event.preventDefault();
                                commitRenameRecord(record);
                              }
                            }}
                          />
                        ) : (
                          <p className="truncate text-body font-medium text-text">
                            {record.title || "未命名记录"}
                          </p>
                        )}
                        <TagPreview tags={record.tags} />
                      </span>
                      {isPinned(record.id) ? <ListPinIndicator /> : null}
                    </LayoutButton>
                    );
                  })
                ) : (
                  <p className="rounded-[var(--radius-8)] border border-dashed border-border px-3 py-4 text-ui text-text-soft">
                    没有匹配的记录。
                  </p>
                )}
              </div>
            ) : (
              <div
                className={cn(
                  "project-sidebar__file-list grid gap-1.5 rounded-[var(--radius-8)] transition-colors",
                )}
              >
                {filteredDocuments.length > 0 ? (
                  filteredDocuments.map((document) => {
                    const item = selectionItem(document);
                    const duplicatePath = duplicateNames.has(document.name)
                      ? fileRelativePath(document.managedPath, owner.rootPath)
                      : undefined;
                    const isEditing = editingDocumentId === document.id;
                    const isContextOpen = contextMenu?.documentId === document.id;
                    const tags = effectiveDocumentTagsById.get(document.id) ?? document.tags;

                    return (
                      <LayoutButton asChild variant="layout" size="layout" key={document.id}><div
                        {...fileSelectionData(item)}
                        role="button"
                        aria-pressed={fileSelection.selected.has(item.key)}
                        className={cn(
                          "project-sidebar__file-row group flex w-full min-w-0 items-center gap-x-2 gap-y-0 rounded-[var(--radius-8)] border px-3 py-2.5 text-left transition-colors",
                          document.id === activeFileId && "is-active",
                          fileSelection.selected.has(item.key) && "is-selected",
                          isEditing ? "" : "context-menu-no-select",
                          fileSelection.selected.has(item.key)
                            ? "border-border-strong bg-[var(--color-accent-ring)]"
                            : document.health === "missing"
                            ? "border-[color-mix(in_srgb,var(--color-danger)_22%,var(--color-border))] bg-[color-mix(in_srgb,var(--color-danger)_4%,var(--color-bg))]"
                            : isContextOpen
                              ? "border-border-strong bg-[color-mix(in_srgb,var(--color-bg-subtle)_88%,var(--color-bg))] shadow-[0_0_0_1px_color-mix(in_srgb,var(--color-text)_4%,transparent)]"
                              : "border-transparent hover:border-border hover:bg-bg",
                        )}
                        aria-current={document.id === activeFileId ? "true" : undefined}
                        data-file-drop-target={document.health === "normal" && !isEditing && document.currentVersionNumber > 0 ? JSON.stringify({ id: document.id, name: document.name, documentId: document.id,
                          projectId: document.projectId, managedPath: document.managedPath, expectedVersionNumber: document.currentVersionNumber }) : undefined}
                        data-health={document.health}
                        data-context-open={isContextOpen || undefined}
                        tabIndex={0}
                        aria-label={buildDocumentAriaLabel(document.baseName, tags, ownerId)}
                        aria-description={duplicatePath}
                        onClick={(event) => handleDocumentClick(document, event)}
                        onMouseDownCapture={(event) => handleDocumentMouseDownCapture(document, event)}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          openContextMenu(document, event.clientX, event.clientY, event);
                        }}
                        onKeyDown={(event) => handleDocumentKeyDown(document, event)}
                      >
                        <span className="project-sidebar__file-icon flex h-6 w-7 shrink-0 items-center justify-center rounded-[var(--radius-6)] bg-bg text-text-soft">
                          <FileIcon name={document.name} size={filesOnly ? 12 : 20} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="project-sidebar__file-title-line flex min-w-0 items-center gap-1.5">
                            {isEditing ? (
                              <LayoutInput data-appearance="layout"
                                data-document-interactive="true"
                                autoFocus
                                value={nameDraft}
                                onChange={(event) => setNameDraft(event.target.value)}
                                onClick={stopPropagation}
                                onDoubleClick={stopPropagation}
                                onBlur={() => commitRename(document)}
                                onKeyDown={(event) =>
                                  handleRenameKeyDown(document as DocumentRecord, event, cancelRename, commitRename)
                                }
                                className="inline-object-input h-6 min-w-0 flex-1 px-1.5 text-[12px] leading-4 text-text outline-none"
                              />
                            ) : (
                              <>
                                <p
                                  className="project-sidebar__file-name min-w-0 flex-1 truncate font-sans text-[12px] font-medium leading-4.5 text-text"
                                  title={document.baseName}
                                  onDoubleClick={(event) => {
                                    stopPropagation(event);
                                    beginRename(document);
                                  }}
                                >
                                  {document.baseName}
                                </p>
                                {document.versionCount > 0 ? (
                                  <DocumentVersionDropdown
                                    document={document as DocumentRecord}
                                    onOpenVersion={(version) => {
                                      openPreview(document, version.versionNumber);
                                    }}
                                  />
                                ) : null}
                              </>
                            )}
                            {document.health !== "normal" ? (
                              <StatusBadge tone="danger" className="shrink-0 px-1 py-0 text-[10px] tracking-[0.1em]">
                                {document.health === "missing" ? "缺失" : document.health === "changed" ? "待核对" : "不可用"}
                              </StatusBadge>
                            ) : null}
                          </span>
                          {duplicatePath && !isEditing ? <span className="project-sidebar__file-path min-w-0 truncate text-caption text-text-muted" title={duplicatePath}>
                            <span className="file-path-full">{duplicatePath}</span>
                            <span className="file-path-parent">{fileParentPath(duplicatePath)}</span>
                          </span> : null}
                        </span>
                        {document.health === "normal" && !isEditing && document.currentVersionNumber > 0 ? <span data-file-drop-update>更新版本</span> : null}
                        {document.isStarred ? <ListPinIndicator label="标星" /> : null}
                      </div></LayoutButton>
                    );
                  })
                ) : (
                  <HomeEmptyState
                    kind={normalizedFileQuery || documentTagId !== null ? "search" : "files"}
                    title={normalizedFileQuery || documentTagId !== null ? "没有匹配的文件" : "还没有文件"}
                    description={normalizedFileQuery || documentTagId !== null ? "试试其他关键词，或清除筛选。" : "拖入文件，或点击添加"}
                    actionLabel={normalizedFileQuery || documentTagId !== null ? undefined : "添加文件"}
                    onAction={() => void pickAndImportFiles()}
                  />
                )}
              </div>
            )}
            </HomeSidebarList>}
            {activeTab === "files" ? <><div data-file-drop-add className="file-drop-copy">复制到 {owner.name} 根目录</div><div data-file-drop-add data-file-drop-move className="file-drop-move">移入…</div><div className="internal-file-drag__destinations"><div data-file-internal-target="">移动到根目录</div><div data-file-internal-choose>选择目录…</div></div></> : null}
        </div>
      </div>

      {contextMenuRecord && recordContextMenu ? (
        <ActionContextMenu
          x={recordContextMenu.x}
          y={recordContextMenu.y}
          ariaLabel="记录操作"
          actions={[
            {
              label: isPinned(contextMenuRecord.id) ? "取消置顶" : "置顶",
              icon: isPinned(contextMenuRecord.id) ? PinOff : Pin,
              onSelect: () => togglePin(contextMenuRecord.id),
            },
            {
              label: "重命名",
              icon: Pencil,
              onSelect: () => beginRenameRecord(contextMenuRecord),
            },
            {
              label: "移动到…",
              icon: FolderInput,
              disabled: !canMove,
              onSelect: () => { setRecordContextMenu(null); openMove({ kind: "record", id: contextMenuRecord.id }); },
            },
            {
              label: "删除记录",
              icon: Trash2,
              tone: "danger",
              onSelect: () => {
                setRecordContextMenu(null);
                void onDeleteRecord?.(contextMenuRecord);
              },
            },
          ]}
          onClose={() => setRecordContextMenu(null)}
        />
      ) : null}

      {/* Context Menu */}
      {contextMenuDocument && contextMenu ? (
        <FileContextMenuPanel x={contextMenu.x} y={contextMenu.y} menuRef={contextMenuRef} onClose={() => setContextMenu(null)}>
          <div className="grid gap-0.5">
            {contextMenu.items.length > 1 ? <DocumentContextMenuAction icon={<Trash2 size={14} />}
              label={`删除所选 ${contextMenu.items.length} 项`} danger disabled={navigationTrash.busy || editingDocument !== null}
              onClick={() => deleteSelection(contextMenu)} /> : <>
            <DocumentContextMenuAction
              icon={<ExternalLink size={14} />}
              label="使用系统默认应用打开"
              disabled={contextMenuDocument.health === "missing"}
              onClick={() => {
                setContextMenu(null);
                void runDesktopAction(contextMenu.openDefault(), "使用系统默认应用打开失败");
              }}
            />
            <DocumentContextMenuAction
              icon={<FolderOpen size={14} />}
              label="打开文件所在位置"
              disabled={contextMenuDocument.health === "missing"}
              onClick={() => {
                setContextMenu(null);
                openDocumentLocation(contextMenuDocument);
              }}
            />
            <DocumentContextMenuAction
              icon={<Pencil size={14} />}
              label="重命名"
              disabled={!canRenameDocument(contextMenuDocument as DocumentRecord)}
              onClick={() => {
                setContextMenu(null);
                beginRename(contextMenuDocument);
              }}
            />
            <DocumentContextMenuAction
              icon={<FolderInput size={14} />}
              label="移动到…"
              disabled={!canMove}
              onClick={() => {
                setContextMenu(null);
                openMove({ kind: "file", id: contextMenuDocument.id });
              }}
            />
            <DocumentContextMenuAction
              icon={<FilePlus2 size={14} />}
              label="登记当前内容并打开"
              disabled={contextMenuDocument.health === "missing"}
              onClick={() => {
                setContextMenu(null);
                void addDocumentVersionAndOpen(contextMenuDocument);
              }}
            />
            <DocumentContextMenuAction
              icon={contextMenuDocument.isStarred ? <PinOff size={14} /> : <Pin size={14} />}
              label={contextMenuDocument.isStarred ? "取消标星" : "标星"}
              onClick={() => {
                setContextMenu(null);
                toggleDocumentStar(contextMenuDocument);
              }}
            />
            <div role="separator" className="my-0.5 h-px bg-border" />
            <DocumentContextMenuAction
              icon={<Trash2 size={14} />}
              label="删除"
              danger
              disabled={navigationTrash.busy || editingDocument !== null}
              onClick={() => deleteSelection(contextMenu)}
            />
            </>}
          </div>

          {contextMenu.items.length === 1 ? <DocumentContextTags
            projectId={ownerId}
            availableTags={projectTags}
            tags={effectiveDocumentTagsById.get(contextMenuDocument.id) ?? contextMenuDocument.tags}
            loading={projectTagSettingsQuery.isLoading}
            onChange={(tagIds) => updateDocumentTags(contextMenuDocument, tagIds)}
          /> : null}
        </FileContextMenuPanel>
      ) : null}

      {moveDialog}
      {/* Import Dialog */}
      {pendingImportPaths ? (
        <DocumentImportTagDialog
          projectId={ownerId}
          paths={pendingImportPaths}
          tags={projectTags}
          selectedTagIds={pendingImportTagIds}
          onChangeSelectedTagIds={setPendingImportTagIds}
          onClose={closeImportTagDialog}
          onConfirm={() => {
            void confirmImportTagDialog();
          }}
        />
      ) : null}
    </aside>
  );
}

function TagPreview({ tags }: { tags: ProjectSidebarRecordItem["tags"] }) {
  if (tags.length === 0) return null;
  return (
    <span className="mt-1.5 flex flex-wrap gap-1">
      {tags.slice(0, 3).map((tag) => (
        <span key={tag.id} className="entity-tag-chip entity-tag-chip--compact">
          <span aria-hidden="true">#</span><span>{tag.label}</span>
        </span>
      ))}
    </span>
  );
}

function buildDocumentAriaLabel(baseName: string, tags: DocumentTagRecord[], projectId: number | null) {
  if (tags.length === 0) {
    return baseName;
  }

  return `${baseName}，${projectId === null ? "工作区" : "项目"}标签：${tags.map((tag) => tag.label).join("、")}`;
}

function buildEffectiveDocumentTags(
  document: ProjectSidebarDocumentItem,
  pendingTagIds: number[] | undefined,
  projectTagLookup: Map<number, { id: number; label: string; colorKey: TagColorKey }>,
): DocumentTagRecord[] {
  if (!pendingTagIds) {
    return document.tags;
  }

  return pendingTagIds
    .map((tagId) => {
      const tag = projectTagLookup.get(tagId) ?? document.tags.find((item) => item.id === tagId);
      return tag
        ? {
            id: tag.id,
            label: tag.label,
            colorKey: tag.colorKey,
          }
        : null;
    })
    .filter((tag): tag is DocumentTagRecord => Boolean(tag));
}

function sameNumberArray(left: number[], right: number[]) {
  if (left.length !== right.length) {
    return false;
  }

  const leftSorted = [...left].sort((a, b) => a - b);
  const rightSorted = [...right].sort((a, b) => a - b);
  return leftSorted.every((value, index) => value === rightSorted[index]);
}
