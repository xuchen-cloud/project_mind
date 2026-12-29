import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { act, fireEvent, render as baseRender, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NoteRecord, ProjectPageData, ProjectRecord } from "../../lib/types";
import {
  PROJECT_RECORD_FOCUS_SAVE_REQUEST_EVENT,
  requestProjectRecordFocusSave,
} from "../../lib/record-focus-save";
import { desktopApi } from "../../services/desktopApi";
import { AgentApiError } from "../../services/agentApi";
import { RecordSaveCoordinator, RecordSaveFailure, type CommittedRecordSnapshot, type RecordSaveResult } from "../../lib/record-save-coordinator";
import { RecordSaveCoordinatorProvider } from "../../lib/record-save-runtime";
import { queryKeys } from "../../lib/queryKeys";
import { RecordFocusResidentPages } from "../record/RecordFocusResidentPages";
import { ProjectNoteFocusPage } from "./ProjectNoteFocusPage";
import { ProjectContentMoveContext } from "../../lib/project-content-move-context";
import { recordDocumentApi } from "../../services/recordDocumentApi";
import { ProjectContentLayoutView } from "./ProjectContentLayoutView";
import { registerProjectContentCloseGuard, withProjectContentMove } from "../../lib/project-content-lifecycle";

vi.mock("../voice/VoiceRecordPanel", () => ({
  VoiceRecordPanel: ({ onMinutesCommitted }: { onMinutesCommitted?: () => void }) =>
    <button onClick={() => onMinutesCommitted?.()}>测试纪要已提交</button>,
}));

vi.mock("../../todo", () => ({
  TodoModuleRail: ({ scope, enabled }: { scope: { kind: string; projectId?: number }; enabled?: boolean }) => (
    <aside aria-label="笔记待办" data-scope={scope.kind} data-project-id={scope.projectId} data-enabled={enabled} />
  ),
}));

vi.mock("../../services/desktopApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/desktopApi")>();
  return { ...actual, desktopApi: { ...actual.desktopApi, confirm: vi.fn() } };
});

const richEditorMocks = vi.hoisted(() => ({
  pendingReviews: 0,
  busy: false,
  save: vi.fn(),
  focus: vi.fn(),
  sourceReveal: vi.fn((_blockId: string) => true),
}));

const noteImageAssetMocks = vi.hoisted(() => ({
  externalizeEmbeddedImageDataUrls: vi.fn(async (value) => value),
}));

const recordExportMocks = vi.hoisted(() => ({
  sources: [] as Array<{ committedHtml: string; recordKind: string }>,
}));

const aiMetadataMocks = vi.hoisted(() => ({
  enqueueAndWait: vi.fn(),
}));

import { fixtureDocument, fixtureEditorState, fixtureBodySave } from "../../test/recordDocumentFixture";
import type { RecordBodySaveInput, RecordTarget } from "../../lib/record-document-types";
import type { RecordHeadChanged } from "../../lib/record-document-events";
const headChanges = vi.hoisted(() => ({ listeners: new Set<(event: RecordHeadChanged) => void>() }));
vi.mock("../../lib/record-document-events", () => ({ subscribeRecordHeadChanges: async (listener: (event: RecordHeadChanged) => void) => {
  headChanges.listeners.add(listener);
  return () => { headChanges.listeners.delete(listener); };
} }));
const recordMocks = vi.hoisted(() => ({
  queryClient: null as QueryClient | null,
  saveProjectRecord: vi.fn(), saveWorkspaceRecord: vi.fn(), bodySave: vi.fn(), editorGet: vi.fn(), editorRegister: vi.fn(async () => null), metadataGet: vi.fn(), metadataApply: vi.fn(),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const original = await importOriginal<typeof import("@tanstack/react-query")>();
  return { ...original, QueryClientProvider: (props: React.ComponentProps<typeof original.QueryClientProvider>) => {
    recordMocks.queryClient = props.client;
    return <original.QueryClientProvider {...props} />;
  } };
});
vi.mock("../../services/agentApi", async (importOriginal) => ({ ...await importOriginal<typeof import("../../services/agentApi")>(), agentApi: { statusGet: async () => ({ binding: { workspaceId: "fixture-workspace", generation: "open-1" } }) } }));
vi.mock("../../services/recordDocumentApi", () => ({ recordDocumentApi: {
  bindingGet: async () => ({ workspaceId: "fixture-workspace", generation: "open-1" }),
  editorGet: recordMocks.editorGet, bodySave: recordMocks.bodySave, metadataGet: recordMocks.metadataGet, metadataApply: recordMocks.metadataApply, checkpoint: vi.fn(),
  editorRegister: recordMocks.editorRegister, editorUnregister: vi.fn(async () => null), editorFlushReply: vi.fn(async () => null),
} }));

const apiMocks = vi.hoisted(() => ({
  projectsList: vi.fn(),
  projectPageGet: vi.fn(),
  projectTagSettingsGet: vi.fn(),
  projectTagUpsert: vi.fn(),
  projectRecordUpsert: vi.fn(),
  aiSettingsGet: vi.fn(),
}));

vi.mock("../../lib/aiJobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/aiJobs")>()),
  enqueueAndWait: aiMetadataMocks.enqueueAndWait,
}));

vi.mock("../../services/projectMindApi", () => ({
  projectMindApi: apiMocks,
}));

vi.mock("../../features/record-export/desktopRecordExportPlatform", () => ({
  createDesktopRecordExporter: (saveCommittedContent: () => Promise<{ committedHtml: string; recordKind: string }>) =>
    async () => {
      recordExportMocks.sources.push(await saveCommittedContent());
      return { kind: "success", path: "/tmp/export.docx", warnings: [], fontSubstituted: false };
    },
}));

vi.mock("../../features/record-export/RecordExportAction", () => ({
  RecordExportAction: ({ exportTo }: { exportTo: (request: object) => Promise<unknown> }) => (
    <button type="button" onClick={() => void exportTo({ format: "docx", targetPath: "/tmp/export.docx" })}>
      测试导出
    </button>
  ),
}));

vi.mock("../../hooks/useContactMentionOptions", () => ({
  useContactMentionOptions: () => ({}),
}));

vi.mock("../../hooks/useInternalReferenceNavigation", () => ({
  useInternalReferenceNavigation: () => vi.fn(),
}));

vi.mock("../../state/feedback-store", () => ({
  useFeedbackStore: () => ({
    pushToast: vi.fn(),
  }),
}));

vi.mock("../../state/ui-store", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../state/ui-store")>(),
  useUiStore: () => ({
    openSettings: vi.fn(),
    pageWidthMode: "adaptive",
    projectSidebarCollapsed: false,
  }),
}));

vi.mock("../rich-editor/noteImageAssets", () => ({
  buildProjectNoteImageAssetHandlers: () => undefined,
  externalizeEmbeddedImageDataUrls: noteImageAssetMocks.externalizeEmbeddedImageDataUrls,
  materializeEmbeddedRecordImages: vi.fn(),
}));

vi.mock("../rich-editor", () => ({
  getRenderableRichTextHtml: ({ html, markdown }: { html?: string; markdown?: string }) =>
    html ?? (markdown ? `<p>${markdown}</p>` : ""),
  normalizeRichEditorValue: (value: { html: string; text: string; markdown: string }) => value,
  RichEditor: ({
    html,
    session,
    onSessionReady,
    controllerRef,
    onSave,
    variant,
    showToolbar,
    autoFocus,
    readOnly,
    sourceBlockNavigation,
    onSourceBlockResult,
  }: {
    html?: string;
    session?: { committedValue: { markdown: string } } | null;
    onSessionReady?: () => void;
    onSave?: (value: { html: string; text: string; markdown: string }) => Promise<unknown>;
    variant?: string;
    showToolbar?: boolean;
    autoFocus?: boolean;
    readOnly?: boolean;
    sourceBlockNavigation?: { blockId: string; key: string } | null;
    onSourceBlockResult?: (located: boolean) => void;
    controllerRef?: {
      current: {
        captureSession: () => object | null;
        isBusy: () => boolean;
        getPendingAiReviewCount: () => number;
        acknowledgeCommittedContent: ReturnType<typeof vi.fn>;
        applyIncomingContent: (html: string) => boolean;
        getValue: () => { html: string; text: string; markdown: string };
        getCommittedValue: () => { html: string; text: string; markdown: string };
        getCommittedDocumentJson: () => ReturnType<typeof fixtureDocument>;
        focus: (position?: "start" | "end" | number) => void;
        save: () => Promise<unknown>;
      } | null;
    };
  }) => {
    const [value, setValue] = useState(session?.committedValue.markdown ?? toPlainText(html ?? ""));
    const valueRef = useRef(value);
    valueRef.current = value;
    useEffect(() => {
      if (sourceBlockNavigation) onSourceBlockResult?.(richEditorMocks.sourceReveal(sourceBlockNavigation.blockId));
    }, [sourceBlockNavigation?.key, onSourceBlockResult]);

    useEffect(() => {
      if (!controllerRef) {
        return;
      }

      controllerRef.current = {
        captureSession: () => richEditorMocks.busy || richEditorMocks.pendingReviews ? null : ({
          committedValue: buildMockRichValue(valueRef.current),
          state: { doc: { toJSON: () => fixtureDocument(valueRef.current) } },
        }),
        isBusy: () => richEditorMocks.busy,
        getPendingAiReviewCount: () => richEditorMocks.pendingReviews,
        acknowledgeCommittedContent: vi.fn(),
        applyIncomingContent: (incomingHtml: string) => {
          if (richEditorMocks.busy || richEditorMocks.pendingReviews || valueRef.current !== toPlainText(html ?? "")) return false;
          setValue(toPlainText(incomingHtml));
          return true;
        },
        getValue: () => buildMockRichValue(valueRef.current),
        getCommittedValue: () => buildMockRichValue(valueRef.current.replace("[AI preview]", "")),
        getCommittedDocumentJson: () => fixtureDocument(valueRef.current.replace("[AI preview]", "")),
        focus: richEditorMocks.focus,
        save: vi.fn(async () => {
          richEditorMocks.save();
          try { return await onSave?.(buildMockRichValue(valueRef.current.replace("[AI preview]", ""))); }
          finally { richEditorMocks.busy = false; }
        }),
      };

      return () => {
        controllerRef.current = null;
      };
    }, [controllerRef, onSave]);
    useEffect(() => { onSessionReady?.(); }, [onSessionReady]);

    return (
      <textarea
        aria-label="正文编辑器"
        data-variant={variant}
        data-show-toolbar={String(showToolbar)}
        data-auto-focus={String(Boolean(autoFocus))}
        readOnly={readOnly}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
    );
  },
}));

const project: ProjectRecord = {
  id: 1,
  name: "Alpha",
  kind: "normal",
  status: "active",
  rootPath: "/tmp/alpha",
  quickNote: "",
  quickNoteMarkdown: "",
  quickNoteHtml: "",
  isArchived: false,
  createdAt: "",
  updatedAt: "",
};

const baseNote: NoteRecord = {
  id: 7,
  projectId: 1,
  title: "旧标题",
  contentMarkdown: "正文",
  contentHtml: "<p>正文</p>",
  tags: [],
  createdAt: "",
  updatedAt: "",
};

let currentNote: NoteRecord;

function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="location-display">{location.pathname}{location.search}</div>;
}

function render(ui: ReactElement, providedQueryClient?: QueryClient, initialEntry = "/projects/1/records/7") {
  const queryClient = providedQueryClient ?? new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  if (!queryClient.getQueryData(queryKeys.workspaceStatus)) {
    queryClient.setQueryData(queryKeys.workspaceStatus, { currentWorkspace: { rootPath: "/tmp/workspace" } });
  }
  const view = baseRender(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/projects/:projectId/records/:noteId" element={ui} />
          <Route path="*" element={null} />
        </Routes>
        <LocationDisplay />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

function buildProjectPage(): ProjectPageData {
  return {
    project,
    records: [currentNote],
    unfinishedTodos: [],
    finishedTodos: [],
    projectDocuments: [],
  };
}

function buildMockRichValue(value: string) {
  return {
    html: value.includes("[managed image]")
      ? `<p>${value}<img src="data:image/png;base64,AA=="></p>`
      : `<p>${value}</p>`,
    text: value,
    markdown: value,
  };
}

function toPlainText(html: string) {
  return html.replace(/<[^>]+>/gu, "");
}

function FocusSwitchHarness() {
  const navigate = useNavigate();
  const params = useParams();
  const projectId = Number.parseInt(params.projectId ?? "", 10);
  const noteId = Number.parseInt(params.noteId ?? "", 10);

  const openRecord = (targetNoteId: number) => {
    const result = requestProjectRecordFocusSave({ projectId, recordId: noteId });
    if (result === "submitted") {
      navigate(`/projects/${projectId}/records/${targetNoteId}`);
    }
  };

  return (
    <>
      <button type="button" onClick={() => openRecord(70)}>打开记录 A</button>
      <button type="button" onClick={() => openRecord(80)}>打开记录 B</button>
      <ProjectNoteFocusPage />
    </>
  );
}

function ResidentFocusSwitchHarness() {
  const navigate = useNavigate();
  const params = useParams();
  const projectId = Number.parseInt(params.projectId ?? "", 10);
  const noteId = Number.parseInt(params.noteId ?? "", 10);

  const openRecord = (targetNoteId: number) => {
    const result = requestProjectRecordFocusSave({ projectId, recordId: noteId });
    if (result === "submitted") {
      navigate(`/projects/${projectId}/records/${targetNoteId}`);
    }
  };

  return (
    <>
      <button type="button" onClick={() => openRecord(70)}>打开驻留记录 A</button>
      <button type="button" onClick={() => openRecord(80)}>打开驻留记录 B</button>
      <button type="button" onClick={() => openRecord(90)}>打开驻留记录 C</button>
      <RecordFocusResidentPages workspaceKey="/tmp/workspace" />
    </>
  );
}

function CrossProjectFocusSwitchHarness() {
  const navigate = useNavigate();
  const params = useParams();
  const projectId = Number.parseInt(params.projectId ?? "", 10);
  const noteId = Number.parseInt(params.noteId ?? "", 10);

  const openRecord = (targetProjectId: number, targetNoteId: number) => {
    const result = requestProjectRecordFocusSave({ projectId, recordId: noteId });
    if (result === "submitted") {
      navigate(`/projects/${targetProjectId}/records/${targetNoteId}`);
    }
  };

  return (
    <>
      <button type="button" onClick={() => openRecord(1, 70)}>打开 Project A Focus</button>
      <button type="button" onClick={() => openRecord(2, 80)}>打开 Project B Focus</button>
      <RecordFocusResidentPages workspaceKey="/tmp/workspace" />
    </>
  );
}

function ResidentFocusVisibilityHarness() {
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setVisible((current) => !current)}>
        切换 Focus 可见性
      </button>
      <ProjectNoteFocusPage visible={visible} />
    </>
  );
}

describe("ProjectNoteFocusPage keyboard flow", () => {
  beforeEach(() => {
    headChanges.listeners.clear();
  richEditorMocks.pendingReviews = 0;
  richEditorMocks.busy = false;
  richEditorMocks.save.mockClear();
    recordMocks.queryClient = null;
    recordMocks.bodySave.mockReset();
    recordMocks.editorGet.mockReset();
    recordMocks.editorRegister.mockReset().mockResolvedValue(null);
    const findRecord = async (target: RecordTarget) => {
      const cached = recordMocks.queryClient?.getQueryData<ProjectPageData>(queryKeys.projectPage(target.scope.kind === "project" ? target.scope.projectId : 1));
      const page = cached ?? await apiMocks.projectPageGet.getMockImplementation()?.();
      return page?.records.find((record: NoteRecord) => record.id === target.recordId) ?? { ...currentNote, id: target.recordId };
    };
    recordMocks.editorGet.mockImplementation(async (_binding, target: RecordTarget) => fixtureEditorState(target, await findRecord(target)));
    recordMocks.bodySave.mockImplementation(async (_binding, input: RecordBodySaveInput) => fixtureBodySave(input, await findRecord(input.target), recordMocks.saveProjectRecord));
    currentNote = { ...baseNote, tags: [] };
    recordExportMocks.sources.length = 0;
    richEditorMocks.focus.mockReset();
    richEditorMocks.sourceReveal.mockReset().mockReturnValue(true);
    noteImageAssetMocks.externalizeEmbeddedImageDataUrls.mockClear();
    apiMocks.projectsList.mockReset();
    apiMocks.projectPageGet.mockReset();
    apiMocks.projectTagSettingsGet.mockReset();
    apiMocks.projectTagUpsert.mockReset();
    recordMocks.saveProjectRecord.mockReset();
    recordMocks.metadataGet.mockReset();
    recordMocks.metadataApply.mockReset();
    recordMocks.metadataGet.mockImplementation(async (_binding,target) => (await recordMocks.editorGet(_binding,target)).metadata);
    apiMocks.aiSettingsGet.mockReset();
    aiMetadataMocks.enqueueAndWait.mockReset();

    apiMocks.projectsList.mockResolvedValue([project]);
    apiMocks.aiSettingsGet.mockResolvedValue(null);
    apiMocks.projectPageGet.mockImplementation(async () => buildProjectPage());
    apiMocks.projectTagSettingsGet.mockResolvedValue({ tags: [] });
    apiMocks.projectTagUpsert.mockImplementation(async ({ label }: { label: string }) => ({
      id: 22,
      label,
      colorKey: "blue",
      usageCount: 0,
      createdAt: "",
      updatedAt: "",
    }));
    recordMocks.saveProjectRecord.mockImplementation(async (input: Partial<NoteRecord> & { tagIds?: number[] }) => {
      currentNote = {
        ...currentNote,
        title: input.title,
        contentMarkdown: input.markdown ?? currentNote.contentMarkdown,
        contentHtml: input.html ?? currentNote.contentHtml,
        tags: input.tagIds?.map((id) => ({ id, label: id === 22 ? "紧急" : `Tag ${id}`, colorKey: "blue" })) ?? currentNote.tags,
      };
      return currentNote;
    });
    recordMocks.metadataApply.mockImplementation(async (_binding,input) => {
      const record = { ...currentNote, title: input.metadata.title, tags: [
        ...input.metadata.tagIds.map((id: number) => ({ id,label: `Tag ${id}`,colorKey: "blue" as const })),
        ...input.newTags.map((tag: { label: string },index: number) => ({ id: 30 + index,label: tag.label,colorKey: "teal" as const })),
      ] };
      currentNote = record;
      return { metadata: { title: record.title,tagIds: record.tags.map((tag) => tag.id),revision: "metadata-ai",updatedAt: "now" },tags: record.tags };
    });
  });

  it("does not save or checkpoint the old Project target again when unmounted after a confirmed move", async () => {
    const moved = { committed: false };
    const persist = vi.fn(async () => ({ updatedAt: "saved", headRevision: 2 }));
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    const view = render(<ProjectContentMoveContext.Provider value={moved}><RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage /></RecordSaveCoordinatorProvider></ProjectContentMoveContext.Provider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    vi.mocked(recordDocumentApi.checkpoint).mockClear(); persist.mockClear();
    moved.committed = true;
    view.unmount();
    await act(async () => { await Promise.resolve(); });
    expect(recordDocumentApi.checkpoint).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(coordinator.getStatus().pendingCount).toBe(0);
  });

  it.each(["during registration", "before first ready render"] as const)("hydrates the saved draft %s and submits the same body again", async (timing) => {
    const target: RecordTarget = { scope: { kind: "project", projectId: 1 }, recordId: 7 };
    const next = fixtureEditorState(target, { ...currentNote, title: "Saved title", contentHtml: "<p>Saved draft</p>", contentMarkdown: "Saved draft" }, 2);
    let finishRegister!: () => void;
    let finishPersist!: () => void;
    recordMocks.editorRegister.mockImplementationOnce(() => new Promise((resolve) => { finishRegister = () => resolve(null); }));
    const persist = vi.fn((snapshot: Readonly<CommittedRecordSnapshot>): Promise<RecordSaveResult> => {
      if (snapshot.canonicalBody!.requestId === "pending-load") return new Promise((resolve) => {
        finishPersist = () => { recordMocks.editorGet.mockResolvedValue(next); resolve({ updatedAt: "saved", headRevision: 2, metadata: next.metadata }); };
      });
      return Promise.resolve({ updatedAt: "saved-again", headRevision: 3 });
    });
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    coordinator.submit({ scope: "project", projectId: 1, workspaceKey: "/tmp/workspace", recordId: 7, title: "Saved title", tagIds: [], defaultCodeLanguage: null,
      committedContent: buildMockRichValue("Saved draft"), canonicalBody: { binding: { workspaceId: "fixture-workspace", generation: "open-1" },
        requestId: "pending-load", baseRevision: 1, document: fixtureDocument("Saved draft"), editSessionId: null, origin: "manual" } });
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage /></RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(recordMocks.editorRegister).toHaveBeenCalledOnce());
    if (timing === "during registration") {
      await act(async () => { finishPersist(); await coordinator.flush("project:1:7"); });
      await act(async () => { finishRegister(); });
    } else {
      await act(async () => {
        finishRegister();
        for (let i = 0; i < 8; ++i) await Promise.resolve();
        finishPersist();
        await coordinator.flush("project:1:7");
      });
    }
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    expect(screen.getByPlaceholderText("记录标题")).toHaveValue("Saved title");
    expect(screen.getByRole("textbox", { name: "正文编辑器" })).toHaveValue("Saved draft");
    await act(async () => { requestProjectRecordFocusSave({ projectId: 1, recordId: 7 }); await coordinator.flush("project:1:7"); });
    expect(persist.mock.calls[1][0].canonicalBody).toMatchObject({ baseRevision: 2, document: fixtureDocument("Saved draft"), metadataBase: next.metadata });
  });

  it("refreshes a committed voice title and its canonical metadata without saving it again", async () => {
    currentNote.isVoice = true;
    const persist = vi.fn(async () => ({ updatedAt: "saved", headRevision: 2 }));
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    const view = render(<RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage /></RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    const incoming = fixtureEditorState({ scope: { kind: "project", projectId: 1 }, recordId: 7 }, { ...currentNote, title: "纪要标题" });
    incoming.metadata.revision = "minutes-metadata";
    recordMocks.editorGet.mockResolvedValue(incoming);
    fireEvent.click(screen.getByText("测试纪要已提交"));
    await waitFor(() => expect(recordMocks.editorGet).toHaveBeenCalledTimes(2));
    expect(screen.getByPlaceholderText("记录标题")).toHaveValue("纪要标题");
    expect(screen.queryByText(/这条记录已在别处更新/)).not.toBeInTheDocument();
    expect(persist).not.toHaveBeenCalled();
    act(() => { requestProjectRecordFocusSave({ projectId: 1, recordId: 7 }); });
    expect(coordinator.getLatestSnapshot("project:1:7")?.canonicalBody?.metadataBase).toEqual(incoming.metadata);
    await act(async () => { await coordinator.flush(); });
    view.unmount();
  });

  it.each(["body", "title"])("preserves an unsaved %s draft when voice minutes commit metadata", async (field) => {
    currentNote.isVoice = true;
    const persist = vi.fn(async () => ({ updatedAt: "saved", headRevision: 2 }));
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    const view = render(<RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage /></RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    const input = field === "body" ? screen.getByLabelText("正文编辑器") : screen.getByPlaceholderText("记录标题");
    fireEvent.change(input, { target: { value: "用户未保存草稿" } });
    recordMocks.editorGet.mockResolvedValue({ ...fixtureEditorState({ scope: { kind: "project", projectId: 1 }, recordId: 7 }, { ...currentNote, title: "纪要标题" }),
      metadata: { title: "纪要标题", tagIds: [], revision: "minutes-metadata", updatedAt: "now" } });
    fireEvent.click(screen.getByText("测试纪要已提交"));
    if (field === "title") expect(await screen.findByText(/这条记录已在别处更新/)).toBeInTheDocument();
    else {
      await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toHaveValue("纪要标题"));
      expect(screen.queryByText(/这条记录已在别处更新/)).not.toBeInTheDocument();
    }
    expect(input).toHaveValue("用户未保存草稿");
    expect(persist).not.toHaveBeenCalled();
    view.unmount();
    await act(async () => { await coordinator.flush(); });
  });

  it("source navigation waits for canonical data and reports old revisions without revealing a block", async () => {
    const id = "a".repeat(32);
    const view = render(<ProjectNoteFocusPage />, undefined, `/projects/1/records/7?sourceBlock=${id}&sourceRevision=0`);
    expect(await screen.findByText("引用版本已变化，无法在当前正文中准确定位来源。")).toBeInTheDocument();
    expect(richEditorMocks.sourceReveal).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "正文编辑器" })).toHaveAttribute("data-auto-focus", "false");
    expect(recordMocks.bodySave).not.toHaveBeenCalled();
    view.unmount();
  });

  it("source navigation reuses a resident record and reveals a second query anchor only when visible", async () => {
    const first = "a".repeat(32); const second = "b".repeat(32);
    function SourceHarness() {
      const navigate = useNavigate(); const [visible, setVisible] = useState(true);
      return <><button onClick={() => setVisible(current => !current)}>切换来源页面可见性</button>
        <button onClick={() => navigate(`/projects/1/records/7?sourceBlock=${second}&sourceRevision=1`)}>打开第二个来源块</button>
        <ProjectNoteFocusPage visible={visible} /></>;
    }
    const view = render(<SourceHarness />, undefined, `/projects/1/records/7?sourceBlock=${first}&sourceRevision=1`);
    await waitFor(() => expect(richEditorMocks.sourceReveal).toHaveBeenCalledWith(first));
    fireEvent.click(screen.getByText("切换来源页面可见性"));
    fireEvent.click(screen.getByText("打开第二个来源块"));
    expect(richEditorMocks.sourceReveal).not.toHaveBeenCalledWith(second);
    fireEvent.click(screen.getByText("切换来源页面可见性"));
    await waitFor(() => expect(richEditorMocks.sourceReveal).toHaveBeenLastCalledWith(second));
    expect(await screen.findByText("已定位引用段落。")).toBeInTheDocument();
    view.unmount();
  });

  it.each([
    ["missing", "/projects/1/records/7", "记录未找到", "/projects/1", "返回项目主页"],
    ["invalid", "/projects/1/records/invalid", "无效的记录ID", "/projects/1", "返回项目主页"],
    ["failed", "/projects/1/records/7", "记录加载失败，请重试", "/projects/1", "返回项目主页"],
    ["invalid", "/projects/invalid/records/7", "无效的记录ID", "/workspace", "返回工作区"],
  ])("error page returns with filters and without a missing focus anchor: %s %s", async (state, route, message, target, label) => {
    if (state === "missing") apiMocks.projectPageGet.mockResolvedValue({ ...buildProjectPage(), records: [] });
    if (state === "failed") apiMocks.projectPageGet.mockRejectedValue(new Error("load failed"));
    render(<ProjectNoteFocusPage />, undefined, `${route}?recordQuery=needle&recordTag=12&focus=record-7`);
    const user = userEvent.setup();

    expect(await screen.findByText(message)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: label }));

    const location = screen.getByTestId("location-display").textContent ?? "";
    const [pathname, search] = location.split("?");
    expect(pathname).toBe(target);
    const params = new URLSearchParams(search);
    expect(params.get("recordQuery")).toBe("needle");
    expect(params.get("recordTag")).toBe("12");
    expect(params.has("focus")).toBe(false);
  });

  it("error page retries a failed record load", async () => {
    apiMocks.projectPageGet.mockRejectedValueOnce(new Error("load failed"));
    render(<ProjectNoteFocusPage />);
    const user = userEvent.setup();

    expect(await screen.findByText("记录加载失败，请重试")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByLabelText("正文编辑器")).toBeInTheDocument();
    expect(apiMocks.projectPageGet).toHaveBeenCalledTimes(2);
  });

  it.each(["missing", "failed", "loading"] as const)(
    "navigation save is not_needed without a draft when %s",
    async (state) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
      if (state === "missing") {
        apiMocks.projectPageGet.mockResolvedValue({ ...buildProjectPage(), records: [] });
      } else if (state === "failed") {
        apiMocks.projectPageGet.mockRejectedValue(new Error("load failed"));
      } else {
        apiMocks.projectPageGet.mockImplementation(() => new Promise(() => {}));
      }
      const persist = vi.fn(async () => ({}));
      const coordinator = new RecordSaveCoordinator({
        workspaceKey: "/tmp/workspace",
        adapter: { persist },
      });
      render(
        <RecordSaveCoordinatorProvider coordinator={coordinator}>
          <ProjectNoteFocusPage />
        </RecordSaveCoordinatorProvider>,
        queryClient,
      );
      if (state !== "loading") {
        await waitFor(() => expect(queryClient.getQueryState(queryKeys.projectPage(1))?.status)
          .toBe(state === "failed" ? "error" : "success"));
      }

      let result;
      act(() => { result = requestProjectRecordFocusSave({ projectId: 1, recordId: 7 }); });

      expect(result).toBe("not_needed");
      expect(coordinator.getLatestSnapshot("project:1:7")).toBeNull();
      expect(coordinator.getStatus().pendingCount).toBe(0);
      expect(persist).not.toHaveBeenCalled();
    },
  );

  it("navigation save follows resident visibility changes", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projectPage(1), buildProjectPage());
    function VisibilityHarness() {
      const [visible, setVisible] = useState(true);
      return <>
        <button type="button" onClick={() => setVisible((value) => !value)}>切换可见性</button>
        <ProjectNoteFocusPage visible={visible} />
      </>;
    }
    const persist = vi.fn(async (snapshot) => ({ headRevision: snapshot.canonicalBody.baseRevision + 1 }));
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}><VisibilityHarness /></RecordSaveCoordinatorProvider>, queryClient);
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).not.toBeDisabled());
    await user.click(screen.getByRole("button", { name: "切换可见性" }));
    await coordinator.flush();
    const hiddenSaveCount = persist.mock.calls.length;
    let result;
    act(() => { result = requestProjectRecordFocusSave({ projectId: 1, recordId: 7 }); });
    expect(result).toBe("submitted");
    await coordinator.flush();
    expect(persist).toHaveBeenCalledTimes(hiddenSaveCount + 1);

    await user.click(screen.getByRole("button", { name: "切换可见性" }));
    act(() => { result = requestProjectRecordFocusSave({ projectId: 1, recordId: 7 }); });
    expect(result).toBe("submitted");
    await coordinator.flush();
    expect(persist).toHaveBeenCalledTimes(hiddenSaveCount + 2);
  });

  it.each([false, true])("hidden resident navigation save responds by identity with draft=%s", (hasDraft) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    if (hasDraft) queryClient.setQueryData(queryKeys.projectPage(1), buildProjectPage());
    const persist = vi.fn(async () => ({}));
    const coordinator = new RecordSaveCoordinator({
      workspaceKey: "/tmp/workspace",
      adapter: { persist },
    });
    render(
      <RecordSaveCoordinatorProvider coordinator={coordinator}>
        <ProjectNoteFocusPage visible={false} />
      </RecordSaveCoordinatorProvider>,
      queryClient,
    );

    let result;
    act(() => { result = requestProjectRecordFocusSave({ projectId: 1, recordId: 7 }); });

    expect(result).toBe(hasDraft ? "failed" : "not_needed");
    expect(coordinator.getLatestSnapshot("project:1:7")).toBeNull();
    expect(persist).not.toHaveBeenCalled();
  });

  it("keeps two visible pages editable with independent source positions, focus and saves", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projectPage(1), { ...buildProjectPage(), records: [currentNote, { ...baseNote, id: 8, title: "Second", contentHtml: "<p>Other</p>" }] });
    const persist = vi.fn(async (value) => ({ headRevision: value.canonicalBody.baseRevision + 1 }));
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    const guards = new Map<number, () => Promise<void>>();
    const register = (id: number) => (guard: () => Promise<void>) => { guards.set(id, guard); return () => { guards.delete(id); }; };
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}>
      <ProjectNoteFocusPage projectIdOverride={1} recordIdOverride={7} visible focused={false} embedded
        searchParamsOverride={new URLSearchParams("sourceBlock=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")} registerCloseGuard={register(7)} />
      <ProjectNoteFocusPage projectIdOverride={1} recordIdOverride={8} visible focused embedded
        searchParamsOverride={new URLSearchParams("sourceBlock=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")} registerCloseGuard={register(8)} />
    </RecordSaveCoordinatorProvider>, queryClient);
    await waitFor(() => expect(screen.getAllByLabelText("正文编辑器").every((editor) => !editor.hasAttribute("readonly"))).toBe(true));
    expect(screen.queryByLabelText("笔记待办")).not.toBeInTheDocument();
    expect(richEditorMocks.sourceReveal).toHaveBeenCalledWith("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(richEditorMocks.sourceReveal).toHaveBeenCalledWith("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    fireEvent.change(screen.getAllByLabelText("正文编辑器")[0], { target: { value: "Changed[AI preview]" } });
    await act(async () => { await guards.get(7)!(); });
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ recordId: 7, committedContent: expect.objectContaining({ markdown: "Changed" }) }));
    expect(persist.mock.calls.some(([snapshot]) => snapshot.recordId === 8)).toBe(false);
  });

  it("awaits the editor save lifecycle before checking post-flush busy state", async () => {
    let guard!: () => Promise<void>;
    const persist = vi.fn(async (snapshot) => {
      // A blur save may become active while the close operation awaits I/O.
      // Its busy flag clears in the editor's own save continuation, after flush.
      richEditorMocks.busy = true;
      return { headRevision: snapshot.canonicalBody.baseRevision + 1 };
    });
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage embedded
      registerCloseGuard={(value) => { guard = value; return () => undefined; }} />
    </RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("正文编辑器"), { target: { value: "First line\nSecond line" } });
    await act(async () => { await expect(guard()).resolves.toBeUndefined(); });
    expect(richEditorMocks.save).toHaveBeenCalledOnce();
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({
      committedContent: expect.objectContaining({ markdown: "First line\nSecond line" }),
    }));
  });

  it.each(["save", "conflict", "review", "busy"])("preserves the editor and rejects explicit close on %s failure", async (failure) => {
    let guard!: () => Promise<void>;
    const persist = vi.fn(async () => {
      if (failure === "conflict") throw new RecordSaveFailure("revision conflict", { retryable: false, code: "REVISION_CONFLICT" });
      throw new Error("save failed");
    });
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage embedded
      registerCloseGuard={(value) => { guard = value; return () => undefined; }} />
    </RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    const editor = screen.getByLabelText("正文编辑器");
    fireEvent.change(editor, { target: { value: "Kept[AI preview]" } });
    richEditorMocks.pendingReviews = failure === "review" ? 1 : 0;
    richEditorMocks.busy = failure === "busy";
    await act(async () => { await expect(guard()).rejects.toThrow(); });
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveValue("Kept[AI preview]");
    if (failure === "save" || failure === "conflict") expect(coordinator.getLatestSnapshot("project:1:7")?.committedContent.markdown).toBe("Kept");
    else expect(persist).not.toHaveBeenCalled();
  });

  it("still rejects close if the draft changes while the editor save is pending", async () => {
    let guard!: () => Promise<void>;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const persist = vi.fn(async (snapshot) => {
      await pending;
      return { headRevision: snapshot.canonicalBody.baseRevision + 1 };
    });
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage embedded
      registerCloseGuard={(value) => { guard = value; return () => undefined; }} />
    </RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    let closing!: Promise<void>;
    act(() => { closing = guard(); void closing.catch(() => undefined); });
    await waitFor(() => expect(persist).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("正文编辑器"), { target: { value: "Newer draft during close" } });
    await act(async () => {
      release();
      await expect(closing).rejects.toThrow("记录状态已变化");
    });
    expect(screen.getByLabelText("正文编辑器")).toHaveValue("Newer draft during close");
  });

  it.each(["NOT_FOUND", "OBJECT_WITHDRAWN"] as const)("keeps a Project Record draft without confirm or discard when move saving fails with %s", async code => {
    const failure = new RecordSaveFailure("Record cannot be saved", { code, retryable: false });
    const persist = vi.fn(async () => { throw failure; });
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    const discard = vi.spyOn(coordinator, "discard");
    const tab = { id: "moving-record", object: { kind: "record" as const, id: 7, title: "目标记录" }, view: {} };
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}>
      <ProjectContentLayoutView scope={{ workspaceId: "fixture-workspace", projectId: 1 }} active
        layout={{ tabs: [tab], panes: [{ id: "left", tabIds: [tab.id], selectedTabId: tab.id }], focusedPaneId: "left", ratio: 0.5 }}
        onOverview={() => undefined} onSelect={() => undefined} onClose={async () => undefined}
        registerLeaveGuard={(prepare, lockObject, moved) => registerProjectContentCloseGuard({
          workspaceRoot: "/strict-project-page", projectId: 1, prepare, lockObject, moved,
        })} renderPage={props => <ProjectNoteFocusPage embedded registerCloseGuard={props.registerCloseGuard} />} />
    </RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    const editor = screen.getByLabelText("正文编辑器");
    fireEvent.change(editor, { target: { value: "必须保留的草稿" } });
    recordMocks.editorGet.mockRejectedValue(new AgentApiError({ code, message: "Record unavailable", retryable: false }));
    vi.mocked(desktopApi.confirm).mockResolvedValue(true);
    const move = vi.fn(async () => undefined);
    await act(async () => {
      await expect(withProjectContentMove("/strict-project-page", 1, { kind: "record", id: 7 }, move)).rejects.toThrow("Record cannot be saved");
    });
    expect(move).not.toHaveBeenCalled();
    expect(desktopApi.confirm).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    expect(coordinator.getLatestSnapshot("project:1:7")?.committedContent.markdown).toBe("必须保留的草稿");
    expect(editor).toHaveValue("必须保留的草稿");
    expect(screen.getByRole("tab", { name: "目标记录" })).toBeInTheDocument();
  });

  it("confirms discarding a deleted Record before close and does not resubmit it on leave", async () => {
    let guard!: () => Promise<void>;
    const persist = vi.fn(async () => { throw new RecordSaveFailure("Record is missing", { retryable: false, code: "NOT_FOUND" }); });
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    const view = render(<RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage embedded
      registerCloseGuard={(value) => { guard = value; return () => undefined; }} /></RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("正文编辑器"), { target: { value: "Deleted draft" } });
    recordMocks.editorGet.mockRejectedValue(new AgentApiError({ code: "NOT_FOUND", message: "Record is missing", retryable: false }));
    vi.mocked(desktopApi.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await act(async () => { await expect(guard()).rejects.toThrow(); });
    expect(desktopApi.confirm).toHaveBeenCalledWith(expect.stringContaining("关闭会丢失"), expect.any(String));
    expect(coordinator.getLatestSnapshot("project:1:7")).not.toBeNull();
    await act(async () => { await expect(guard()).resolves.toBeUndefined(); });
    expect(coordinator.getLatestSnapshot("project:1:7")).toBeNull();
    act(() => { expect(requestProjectRecordFocusSave({ projectId: 1, recordId: 7 })).toBe("not_needed"); });
    fireEvent.change(screen.getByLabelText("正文编辑器"), { target: { value: "New draft after cancellation elsewhere" } });
    vi.mocked(desktopApi.confirm).mockResolvedValueOnce(false);
    await act(async () => { await expect(guard()).rejects.toThrow("已取消关闭"); });
    expect(coordinator.getLatestSnapshot("project:1:7")?.committedContent.markdown).toBe("New draft after cancellation elsewhere");
    vi.mocked(desktopApi.confirm).mockResolvedValueOnce(true);
    await act(async () => { await expect(guard()).resolves.toBeUndefined(); });
    view.unmount();
    await Promise.resolve();
    expect(coordinator.getStatus().pendingCount).toBe(0);
  });

  it("closes only its own save queue even when another Record has a failed save", async () => {
    let guard!: () => Promise<void>;
    const persist = vi.fn(async (snapshot) => {
      if (snapshot.recordId === 8) throw new Error("other Record failed");
      return { headRevision: snapshot.canonicalBody.baseRevision + 1 };
    });
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: { persist } });
    coordinator.submit({ scope: "project", workspaceKey: "/tmp/workspace", projectId: 1, recordId: 8,
      title: "Other", tagIds: [], defaultCodeLanguage: null, committedContent: buildMockRichValue("Other") });
    await expect(coordinator.flush("project:1:8")).rejects.toThrow("other Record failed");
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}><ProjectNoteFocusPage embedded
      registerCloseGuard={(value) => { guard = value; return () => undefined; }} /></RecordSaveCoordinatorProvider>);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    await act(async () => { await expect(guard()).resolves.toBeUndefined(); });
    expect(coordinator.getRecordStatus("project:1:8").phase).toBe("error");
    expect(coordinator.getRecordStatus("project:1:7").phase).toBe("idle");
  });

  it("retains the same editor and draft when its stable parent changes grid columns", async () => {
    function Harness() {
      const [column, setColumn] = useState(1);
      return <><button onClick={() => setColumn(2)}>Move Record</button>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
          <div key="record-7" style={{ gridColumn: column }}><ProjectNoteFocusPage embedded /></div>
        </div></>;
    }
    render(<Harness />);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    const editor = screen.getByLabelText("正文编辑器");
    fireEvent.change(editor, { target: { value: "Moved draft" } });
    fireEvent.click(screen.getByText("Move Record"));
    expect(screen.getByDisplayValue("Moved draft")).toBe(editor);
    act(() => { expect(requestProjectRecordFocusSave({ projectId: 1, recordId: 7 })).toBe("submitted"); });
    await waitFor(() => expect(recordMocks.saveProjectRecord).toHaveBeenCalledWith(expect.objectContaining({ noteId: 7, markdown: "Moved draft" })));
  });

  it("keeps a hidden page with pending AI review mounted and permits missing objects without a draft to close", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projectPage(1), buildProjectPage());
    const guards = new Map<number, () => Promise<void>>();
    const register = (id: number) => (value: () => Promise<void>) => { guards.set(id, value); return () => undefined; };
    function Harness() {
      const [visible, setVisible] = useState(true);
      return <><button onClick={() => setVisible(false)}>Hide pending</button>
        <ProjectNoteFocusPage embedded visible={visible} registerCloseGuard={register(7)} />
        <ProjectNoteFocusPage embedded projectIdOverride={1} recordIdOverride={999} visible={false} registerCloseGuard={register(999)} />
      </>;
    }
    render(<Harness />, queryClient);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    const editor = screen.getByLabelText("正文编辑器");
    richEditorMocks.pendingReviews = 1;
    fireEvent.change(editor, { target: { value: "Normal[AI preview]" } });
    fireEvent.click(screen.getByText("Hide pending"));
    await act(async () => { await expect(guards.get(7)!()).rejects.toThrow("AI"); });
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveValue("Normal[AI preview]");
    await expect(guards.get(999)!()).resolves.toBeUndefined();
  });

  it("pauses a safely saved hidden embedded editor and restores its draft on return", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projectPage(1), buildProjectPage());
    const coordinator = new RecordSaveCoordinator({ workspaceKey: "/tmp/workspace", adapter: {
      persist: vi.fn(async (value) => ({ headRevision: value.canonicalBody.baseRevision + 1 })),
    } });
    function Harness() {
      const [visible, setVisible] = useState(true);
      return <><button onClick={() => setVisible(!visible)}>Toggle embedded</button>
        <ProjectNoteFocusPage embedded visible={visible} /></>;
    }
    render(<RecordSaveCoordinatorProvider coordinator={coordinator}><Harness /></RecordSaveCoordinatorProvider>, queryClient);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    const scroll = screen.getByTestId("project-record-focus-scroll");
    scroll.scrollTop = 184;
    fireEvent.change(screen.getByLabelText("正文编辑器"), { target: { value: "Suspended draft" } });
    fireEvent.click(screen.getByText("Toggle embedded"));
    await waitFor(() => expect(screen.queryByLabelText("正文编辑器")).not.toBeInTheDocument());
    let outcome;
    act(() => { outcome = requestProjectRecordFocusSave({ projectId: 1, recordId: 7 }); });
    expect(outcome).toBe("submitted");
    scroll.scrollTop = 0;
    fireEvent.click(screen.getByText("Toggle embedded"));
    expect(await screen.findByDisplayValue("Suspended draft")).toBeInTheDocument();
    expect(scroll.scrollTop).toBe(184);
  });

  it("accepts committed Agent content while a saved embedded editor is paused", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    client.setQueryData(queryKeys.projectPage(1), buildProjectPage());
    function Harness() {
      const [visible, setVisible] = useState(true);
      return <><button onClick={() => setVisible(value => !value)}>Toggle incoming</button><ProjectNoteFocusPage embedded visible={visible} /></>;
    }
    render(<Harness />, client);
    await waitFor(() => expect(screen.getByPlaceholderText("记录标题")).toBeEnabled());
    fireEvent.click(screen.getByText("Toggle incoming"));
    await waitFor(() => expect(screen.queryByLabelText("正文编辑器")).not.toBeInTheDocument());
    const target: RecordTarget = { scope: { kind: "project", projectId: 1 }, recordId: 7 };
    const incoming = fixtureEditorState(target, { ...currentNote, contentMarkdown: "Agent committed", contentHtml: "<p>Agent committed</p>" });
    incoming.head.headRevision = 9;
    recordMocks.editorGet.mockResolvedValue(incoming);
    await act(async () => {
      for (const listener of headChanges.listeners) listener({ binding: { workspaceId: "fixture-workspace", generation: "open-1" }, target,
        requestId: "agent-update", headRevision: 9, metadataRevision: null });
    });
    fireEvent.click(screen.getByText("Toggle incoming"));
    expect(await screen.findByDisplayValue("Agent committed")).toBeInTheDocument();
    expect(screen.queryByText(/记录已在其他位置更新/)).not.toBeInTheDocument();
  });

  it("hands a cold record from one static skeleton to ready content", async () => {
    vi.useFakeTimers();
    let resolvePage!: (value: ProjectPageData) => void;
    apiMocks.projectPageGet.mockImplementationOnce(() => new Promise((resolve) => { resolvePage = resolve; }));
    const view = render(<ProjectNoteFocusPage />);

    expect(screen.queryByRole("status", { name: "正在加载项目记录" })).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(119));
    expect(screen.queryByRole("status", { name: "正在加载项目记录" })).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole("status", { name: "正在加载项目记录" })).toHaveAttribute("data-variant", "record");
    expect(view.container.querySelector(".animate-spin, .spin")).toBeNull();

    vi.useRealTimers();
    await act(async () => resolvePage(buildProjectPage()));
    expect(await screen.findByLabelText("正文编辑器")).toHaveValue("正文");
    expect(screen.queryByRole("status", { name: "正在加载项目记录" })).not.toBeInTheDocument();
    expect(view.container.querySelector("[data-focus-page-key]" )).toHaveAttribute("data-cold-entry", "true");
  });

  it("renders a cached record synchronously without a cold entrance", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projects.all, [project]);
    queryClient.setQueryData(queryKeys.projectPage(1), buildProjectPage());

    const view = render(<ProjectNoteFocusPage />, queryClient);

    expect(screen.queryByRole("status", { name: /正在加载/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("正文编辑器")).toHaveValue("正文");
    expect(view.container.querySelector("[data-focus-page-key]")).not.toHaveAttribute("data-cold-entry");
  });

  it("offers AI title and Tag filling in a Project Record", async () => {
    render(<ProjectNoteFocusPage />);

    expect(
      await screen.findByRole("button", { name: "AI 填写标题和标签" }),
    ).toBeEnabled();
  });

  it("applies AI metadata through the Project Record atomic save path", async () => {
    apiMocks.aiSettingsGet.mockResolvedValue({
      profiles: [],
      bindings: [],
      hasUsableDefault: true,
      hasUsableImageDefault: false,
      securityMode: "workspace",
      aiSecretsUnlocked: true,
      execution: { maxConcurrency: 1 },
      network: { mode: "system", proxyUrl: null, username: null, hasStoredPassword: false },
      editorSkills: [],
    });
    apiMocks.projectTagSettingsGet.mockResolvedValue({
      tags: [{ id: 12, label: "用户研究", colorKey: "teal", usageCount: 2, createdAt: "", updatedAt: "" }],
    });
    aiMetadataMocks.enqueueAndWait.mockResolvedValue({
      id: 9,
      kind: "record_metadata",
      targetKey: "record-ai-metadata:project:1:7",
      status: "succeeded",
      queuedAt: "",
      result: {
        kind: "record_metadata",
        metadata: { title: "访谈结论", existingTagIds: [12], newTags: ["可用性"] },
      },
    });
    render(<ProjectNoteFocusPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "AI 填写标题和标签" }));

    await waitFor(() => expect(recordMocks.metadataApply).toHaveBeenCalledWith(expect.any(Object),{
      metadata: { target: { scope: { kind: "project",projectId: 1 },recordId: 7 },title: "访谈结论",tagIds: [12],expectedRevision: expect.any(String) },
      newTags: [{ label: "可用性",colorKey: expect.any(String) }],
    },expect.any(String)));
    expect(aiMetadataMocks.enqueueAndWait).toHaveBeenCalledWith(expect.objectContaining({
      kind: "record_metadata",
      input: expect.objectContaining({ markdown: "正文" }),
    }), { workspaceId: "fixture-workspace", generation: "open-1" });
    expect(screen.getByDisplayValue("访谈结论")).toBeInTheDocument();
  });

  it("does not refetch cached Project Labels when a Warm Focus becomes Active", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projects.all, [project]);
    queryClient.setQueryData(queryKeys.projectPage(1), buildProjectPage());
    queryClient.setQueryData(
      queryKeys.projectTags.project(1),
      { tags: [] },
      { updatedAt: Date.now() - 60_000 },
    );

    render(<ResidentFocusVisibilityHarness />, queryClient);
    const user = userEvent.setup();
    await screen.findByLabelText("正文编辑器");
    await user.click(screen.getByRole("button", { name: "切换 Focus 可见性" }));
    await user.click(screen.getByRole("button", { name: "切换 Focus 可见性" }));

    expect(apiMocks.projectTagSettingsGet).not.toHaveBeenCalled();
  });

  it("awaits an in-flight save and exports ordinary edits without pending AI preview", async () => {
    const user = userEvent.setup();
    let finishSave: ((value: NoteRecord) => void) | undefined;
    recordMocks.saveProjectRecord.mockImplementationOnce(() => new Promise<NoteRecord>((resolve) => {
      finishSave = resolve;
    }));
    render(<ProjectNoteFocusPage />);

    await waitFor(() => expect(screen.getByLabelText("正文编辑器")).not.toHaveAttribute("readonly"));
    const editor = screen.getByLabelText("正文编辑器");
    await waitFor(() => expect(screen.getByLabelText("正文编辑器")).not.toHaveAttribute("readonly"));
    await user.clear(editor);
    fireEvent.change(editor, { target: { value: "未保存普通编辑[AI preview]" } });
    await user.click(screen.getByRole("button", { name: "测试导出" }));

    await waitFor(() => expect(recordMocks.saveProjectRecord).toHaveBeenCalled());
    expect(recordExportMocks.sources).toHaveLength(0);
    finishSave?.({ ...currentNote, contentHtml: "<p>未保存普通编辑</p>" });
    await waitFor(() => expect(recordExportMocks.sources).toHaveLength(1));
    expect(recordExportMocks.sources[0]).toMatchObject({
      recordKind: "project",
      committedHtml: "<p>未保存普通编辑</p>",
    });
    expect(recordExportMocks.sources[0]?.committedHtml).not.toContain("AI preview");
  });

  it("saves the title with Tab and focuses the tag input", async () => {
    const user = userEvent.setup();
    render(<ProjectNoteFocusPage />);

    const titleInput = await screen.findByPlaceholderText("记录标题");
    await waitFor(() => expect(titleInput).toBeEnabled());
    await user.clear(titleInput);
    await user.type(titleInput, "新标题");
    await user.keyboard("{Tab}");

    const tagInput = screen.getByRole("combobox", { name: "新增标签" });
    await waitFor(() => expect(tagInput).toHaveFocus());
    expect(recordMocks.saveProjectRecord).toHaveBeenCalledWith(
      expect.objectContaining({ noteId: 7, title: "新标题" }),
    );
    expect(apiMocks.projectRecordUpsert).not.toHaveBeenCalled();
    expect(recordMocks.bodySave).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ metadata: expect.objectContaining({ title: "新标题" }) }), expect.any(String));
  });

  it("does not steal body focus when title saving completes after the reader moved on", async () => {
    let finish!: (record: NoteRecord) => void;
    recordMocks.saveProjectRecord.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const user = userEvent.setup();
    render(<ProjectNoteFocusPage />);
    const title = await screen.findByPlaceholderText("记录标题");
    await waitFor(() => expect(title).toBeEnabled());
    await user.clear(title);
    await user.type(title, "新标题");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(recordMocks.saveProjectRecord).toHaveBeenCalledOnce());
    const body = screen.getByRole("textbox", { name: "正文编辑器" });
    body.focus();
    await act(async () => finish({ ...currentNote, title: "新标题" }));
    expect(body).toHaveFocus();
    expect(screen.getByRole("combobox", { name: "新增标签" })).not.toHaveFocus();
  });

  it.each([false, true])("keeps the focus page height constrained without a local Todo rail (embedded=%s)", async (embedded) => {
    render(<ProjectNoteFocusPage embedded={embedded} />);

    const scroll = await screen.findByTestId("project-record-focus-scroll");
    expect(screen.queryByRole("complementary", { name: "笔记待办" })).not.toBeInTheDocument();
    expect(scroll).toHaveClass("project-overview-focus__scroll");
    expect(scroll.parentElement).toHaveClass(
      "project-overview-focus",
      "h-full",
      "min-h-0",
    );
    expect(screen.getByLabelText("正文编辑器")).toHaveAttribute("data-variant", "page");
    expect(screen.getByLabelText("正文编辑器")).toHaveAttribute(
      "data-show-toolbar",
      "false",
    );
  });

  it("saves the title with Enter and focuses the tag input", async () => {
    const user = userEvent.setup();
    render(<ProjectNoteFocusPage />);

    const titleInput = await screen.findByPlaceholderText("记录标题");
    await waitFor(() => expect(titleInput).toBeEnabled());
    await user.clear(titleInput);
    await user.type(titleInput, "回车标题");
    await user.keyboard("{Enter}");

    const tagInput = screen.getByRole("combobox", { name: "新增标签" });
    await waitFor(() => expect(tagInput).toHaveFocus());
    expect(recordMocks.saveProjectRecord).toHaveBeenCalledWith(
      expect.objectContaining({ noteId: 7, title: "回车标题" }),
    );
  });

  it("saves a tag with Enter and focuses the rich editor body", async () => {
    const user = userEvent.setup();
    render(<ProjectNoteFocusPage />);

    const tagInput = await screen.findByRole("combobox", { name: "新增标签" });
    await user.type(tagInput, "紧急{Enter}");

    await waitFor(() => {
      expect(apiMocks.projectTagUpsert).toHaveBeenCalledWith({
        projectId: 1,
        label: "紧急",
        colorKey: expect.any(String),
      }, { workspaceId: "fixture-workspace", generation: "open-1" });
    });
    await waitFor(() => expect(richEditorMocks.focus).toHaveBeenCalledWith("end"));
  });

  it("preserves the current title when saving a new tag before a separate title save", async () => {
    const user = userEvent.setup();
    render(<ProjectNoteFocusPage />);

    const titleInput = await screen.findByPlaceholderText("记录标题");
    await waitFor(() => expect(titleInput).toBeEnabled());
    await user.clear(titleInput);
    await user.type(titleInput, "直接加标签的标题");

    const tagInput = screen.getByRole("combobox", { name: "新增标签" });
    await user.click(tagInput);
    await user.type(tagInput, "紧急{Enter}");

    await waitFor(() => {
      expect(recordMocks.saveProjectRecord).toHaveBeenLastCalledWith(
        expect.objectContaining({
          noteId: 7,
          title: "直接加标签的标题",
          tagIds: [22],
        }),
      );
    });
  });

  it("captures complete committed metadata when navigation requests a forced save", async () => {
    currentNote = {
      ...currentNote,
      defaultCodeLanguage: "python",
      tags: [{ id: 5, label: "Source", colorKey: "blue" }],
    };
    render(<ProjectNoteFocusPage />);

    const user = userEvent.setup();
    const title = await screen.findByPlaceholderText("记录标题");
    await waitFor(() => expect(title).toBeEnabled());
    await user.clear(title);
    await user.type(title, "最新标题");
    const editor = screen.getByLabelText("正文编辑器");
    await waitFor(() => expect(screen.getByLabelText("正文编辑器")).not.toHaveAttribute("readonly"));
    await user.clear(editor);
    fireEvent.change(editor, {
      target: { value: "最后一个字符！[managed image][AI preview]" },
    });
    const scroll = screen.getByTestId("project-record-focus-scroll");
    scroll.scrollTop = 184;

    window.dispatchEvent(
      new CustomEvent(PROJECT_RECORD_FOCUS_SAVE_REQUEST_EVENT, {
        detail: {
          projectId: 1,
          recordId: 7,
          respond: vi.fn(),
        },
      }),
    );

    await waitFor(() => {
      expect(recordMocks.saveProjectRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          noteId: 7,
          title: "最新标题",
          markdown: "最后一个字符！[managed image]",
          html: expect.stringContaining("data:image/png;base64,AA=="),
          defaultCodeLanguage: "python",
          tagIds: [5],
        }),
      );
    });
    expect(recordMocks.bodySave.mock.calls.at(-1)?.[1].document).toEqual(fixtureDocument("最后一个字符！[managed image]"));
    expect(apiMocks.projectRecordUpsert).not.toHaveBeenCalled();
    expect(recordMocks.saveProjectRecord).toHaveBeenCalledTimes(2);
    expect(scroll.scrollTop).toBe(184);
  });

  it("does not reinitialize the same focus editor after its query refreshes", async () => {
    const user = userEvent.setup();
    const { queryClient } = render(<ProjectNoteFocusPage />);

    const titleInput = await screen.findByPlaceholderText("记录标题");
    await waitFor(() => expect(titleInput).toBeEnabled());
    await user.clear(titleInput);
    await user.type(titleInput, "尚未离开的本地标题");

    currentNote = {
      ...currentNote,
      title: "服务端刷新标题",
      contentMarkdown: "服务端刷新正文",
      contentHtml: "<p>服务端刷新正文</p>",
    };
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: queryKeys.projectPage(1) });
    });

    expect(titleInput).toHaveValue("尚未离开的本地标题");
  });

  it("reuses the two most recent Project Record Focus editors without another project-page request", async () => {
    const user = userEvent.setup();
    const notes = [
      { ...baseNote, id: 70, title: "记录 A", contentMarkdown: "正文 A", contentHtml: "<p>正文 A</p>" },
      { ...baseNote, id: 80, title: "记录 B", contentMarkdown: "正文 B", contentHtml: "<p>正文 B</p>" },
      { ...baseNote, id: 90, title: "记录 C", contentMarkdown: "正文 C", contentHtml: "<p>正文 C</p>" },
    ];
    const projectPage = {
      project,
      records: notes,
      unfinishedTodos: [],
      finishedTodos: [],
      projectDocuments: [],
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projectPage(1), projectPage);
    queryClient.setQueryData(queryKeys.projects.all, [project]);
    const coordinator = new RecordSaveCoordinator({
      workspaceKey: "/tmp/workspace",
      adapter: { persist: vi.fn(async (value) => ({ updatedAt: "saved", headRevision: value.canonicalBody.baseRevision + 1 })) },
    });

    baseRender(
      <QueryClientProvider client={queryClient}>
        <RecordSaveCoordinatorProvider coordinator={coordinator}>
          <MemoryRouter initialEntries={["/projects/1/records/70"]}>
            <Routes>
              <Route
                path="/projects/:projectId/records/:noteId"
                element={<ResidentFocusSwitchHarness />}
              />
            </Routes>
          </MemoryRouter>
        </RecordSaveCoordinatorProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByDisplayValue("正文 A")).not.toHaveAttribute("readonly"));
    const editorA = screen.getByDisplayValue("正文 A");
    await waitFor(() => expect(editorA).not.toHaveAttribute("readonly"));
    await user.clear(editorA);
    await user.type(editorA, "本地正文 A");
    expect(apiMocks.projectPageGet).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "打开驻留记录 B" }));
    await waitFor(() => expect(screen.getByDisplayValue("正文 B")).not.toHaveAttribute("readonly"));
    const editorB = screen.getByDisplayValue("正文 B");
    expect(document.querySelectorAll("[data-record-focus-resident-key]")).toHaveLength(2);
    expect(editorA).toHaveAttribute("readonly");
    expect(editorA).toHaveAttribute("data-auto-focus", "false");
    expect(editorA.closest("[data-record-focus-resident-key]")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(editorA.closest("[data-record-focus-resident-key]")).toHaveAttribute("inert");
    expect(editorB).not.toHaveAttribute("readonly");

    queryClient.setQueryData<ProjectPageData>(queryKeys.projectPage(1), {
      ...projectPage,
      records: notes.map((note) =>
        note.id === 70
          ? { ...note, contentMarkdown: "后台刷新正文 A", contentHtml: "<p>后台刷新正文 A</p>" }
          : note,
      ),
    });

    await user.click(screen.getByRole("button", { name: "打开驻留记录 A" }));
    expect(await screen.findByDisplayValue("本地正文 A")).toBe(editorA);
    expect(apiMocks.projectPageGet).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "打开驻留记录 C" }));
    expect(await screen.findByDisplayValue("正文 C")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-record-focus-resident-key]")).toHaveLength(2);
    expect(editorB).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开驻留记录 B" }));
    expect(await screen.findByDisplayValue("正文 B")).not.toBe(editorB);
    expect(apiMocks.projectPageGet).not.toHaveBeenCalled();
  });

  it("reuses the same Focus editors across Projects under one Workspace-wide limit", async () => {
    const user = userEvent.setup();
    const projectB = { ...project, id: 2, name: "Beta", rootPath: "/tmp/beta" };
    const noteA = {
      ...baseNote,
      id: 70,
      projectId: 1,
      title: "Project A Record",
      contentMarkdown: "Project A 正文",
      contentHtml: "<p>Project A 正文</p>",
    };
    const noteB = {
      ...baseNote,
      id: 80,
      projectId: 2,
      title: "Project B Record",
      contentMarkdown: "Project B 正文",
      contentHtml: "<p>Project B 正文</p>",
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData(queryKeys.projects.all, [project, projectB]);
    queryClient.setQueryData<ProjectPageData>(queryKeys.projectPage(1), {
      project,
      records: [noteA],
      unfinishedTodos: [],
      finishedTodos: [],
      projectDocuments: [],
    });
    queryClient.setQueryData<ProjectPageData>(queryKeys.projectPage(2), {
      project: projectB,
      records: [noteB],
      unfinishedTodos: [],
      finishedTodos: [],
      projectDocuments: [],
    });
    const coordinator = new RecordSaveCoordinator({
      workspaceKey: "/tmp/workspace",
      adapter: { persist: vi.fn(async (value) => ({ updatedAt: "saved", headRevision: value.canonicalBody.baseRevision + 1 })) },
    });

    baseRender(
      <QueryClientProvider client={queryClient}>
        <RecordSaveCoordinatorProvider coordinator={coordinator}>
          <MemoryRouter initialEntries={["/projects/1/records/70"]}>
            <Routes>
              <Route
                path="/projects/:projectId/records/:noteId"
                element={<CrossProjectFocusSwitchHarness />}
              />
            </Routes>
          </MemoryRouter>
        </RecordSaveCoordinatorProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByDisplayValue("Project A 正文")).not.toHaveAttribute("readonly"));
    const editorA = screen.getByDisplayValue("Project A 正文");
    await user.click(screen.getByRole("button", { name: "打开 Project B Focus" }));
    await screen.findByDisplayValue("Project B 正文");
    await user.click(screen.getByRole("button", { name: "打开 Project A Focus" }));

    expect(await screen.findByDisplayValue("Project A 正文")).toBe(editorA);
    expect(document.querySelectorAll("[data-record-focus-resident-key]")).toHaveLength(2);
    expect(apiMocks.projectPageGet).not.toHaveBeenCalled();
  });

  it("restores an evicted Project Record Focus from the latest pending save snapshot", async () => {
    const user = userEvent.setup();
    const notes = [
      { ...baseNote, id: 70, title: "记录 A", contentMarkdown: "旧正文 A", contentHtml: "<p>旧正文 A</p>" },
      { ...baseNote, id: 80, title: "记录 B", contentMarkdown: "正文 B", contentHtml: "<p>正文 B</p>" },
      { ...baseNote, id: 90, title: "记录 C", contentMarkdown: "正文 C", contentHtml: "<p>正文 C</p>" },
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData<ProjectPageData>(queryKeys.projectPage(1), {
      project,
      records: notes,
      unfinishedTodos: [],
      finishedTodos: [],
      projectDocuments: [],
    });
    queryClient.setQueryData(queryKeys.projects.all, [project]);
    const coordinator = new RecordSaveCoordinator({
      workspaceKey: "/tmp/workspace",
      adapter: { persist: vi.fn(() => new Promise(() => undefined)) },
    });

    baseRender(
      <QueryClientProvider client={queryClient}>
        <RecordSaveCoordinatorProvider coordinator={coordinator}>
          <MemoryRouter initialEntries={["/projects/1/records/70"]}>
            <Routes>
              <Route
                path="/projects/:projectId/records/:noteId"
                element={<ResidentFocusSwitchHarness />}
              />
            </Routes>
          </MemoryRouter>
        </RecordSaveCoordinatorProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByDisplayValue("旧正文 A")).not.toHaveAttribute("readonly"));
    const editorA = screen.getByDisplayValue("旧正文 A");
    await waitFor(() => expect(editorA).not.toHaveAttribute("readonly"));
    await user.clear(editorA);
    await user.type(editorA, "延迟保存的最新正文 A");
    await user.click(screen.getByRole("button", { name: "打开驻留记录 B" }));
    await screen.findByDisplayValue("正文 B");
    await user.click(screen.getByRole("button", { name: "打开驻留记录 C" }));
    await screen.findByDisplayValue("正文 C");
    expect(editorA).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开驻留记录 A" }));
    expect(await screen.findByDisplayValue("延迟保存的最新正文 A")).toBeInTheDocument();
    expect(apiMocks.projectPageGet).not.toHaveBeenCalled();
  });

  it("initializes from a failed save snapshot before stale Query data", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    queryClient.setQueryData<ProjectPageData>(queryKeys.projectPage(1), {
      project,
      records: [
        {
          ...baseNote,
          id: 70,
          title: "Query 旧标题",
          contentMarkdown: "Query 旧正文",
          contentHtml: "<p>Query 旧正文</p>",
        },
      ],
      unfinishedTodos: [],
      finishedTodos: [],
      projectDocuments: [],
    });
    queryClient.setQueryData(queryKeys.projects.all, [project]);
    const coordinator = new RecordSaveCoordinator({
      workspaceKey: "/tmp/workspace",
      adapter: { persist: vi.fn(async () => { throw new Error("save failed"); }) },
    });
    coordinator.submit({
      scope: "project",
      workspaceKey: "/tmp/workspace",
      projectId: 1,
      recordId: 70,
      title: "失败快照标题",
      tagIds: [],
      defaultCodeLanguage: "typescript",
      committedContent: buildMockRichValue("失败快照最新正文"),
    });
    await vi.waitFor(() => {
      expect(coordinator.getRecordStatus("project:1:70").phase).toBe("error");
    });

    baseRender(
      <QueryClientProvider client={queryClient}>
        <RecordSaveCoordinatorProvider coordinator={coordinator}>
          <MemoryRouter initialEntries={["/projects/1/records/70"]}>
            <Routes>
              <Route
                path="/projects/:projectId/records/:noteId"
                element={<ProjectNoteFocusPage />}
              />
            </Routes>
          </MemoryRouter>
        </RecordSaveCoordinatorProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByPlaceholderText("记录标题")).toHaveValue("失败快照标题");
    expect(screen.getByDisplayValue("失败快照最新正文")).toBeInTheDocument();
    expect(apiMocks.projectPageGet).not.toHaveBeenCalled();
  });

  it("saves edited content before switching records and restores its previous scroll position", async () => {
    const user = userEvent.setup();
    const notes = new Map<number, NoteRecord>([
      [70, { ...baseNote, id: 70, title: "记录 A", contentMarkdown: "正文 A", contentHtml: "<p>正文 A</p>" }],
      [80, { ...baseNote, id: 80, title: "记录 B", contentMarkdown: "正文 B", contentHtml: "<p>正文 B</p>" }],
    ]);
    apiMocks.projectPageGet.mockImplementation(async () => ({
      project,
      records: Array.from(notes.values()),
      unfinishedTodos: [],
      finishedTodos: [],
      projectDocuments: [],
    }));
    recordMocks.saveProjectRecord.mockImplementation(async (input: {
      noteId: number;
      title?: string;
      markdown: string;
      html: string;
      defaultCodeLanguage?: string | null;
      tagIds?: number[];
    }) => {
      const previous = notes.get(input.noteId)!;
      const saved = {
        ...previous,
        title: input.title ?? null,
        contentMarkdown: input.markdown,
        contentHtml: input.html,
        defaultCodeLanguage: input.defaultCodeLanguage ?? null,
      };
      notes.set(input.noteId, saved);
      return saved;
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(["workspace-status"], { currentWorkspace: { rootPath: "/tmp/workspace" } });
    baseRender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/1/records/70"]}>
          <Routes>
            <Route path="/projects/:projectId/records/:noteId" element={<FocusSwitchHarness />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByLabelText("正文编辑器")).not.toHaveAttribute("readonly"));
    const editorA = screen.getByLabelText("正文编辑器");
    const scrollA = screen.getByTestId("project-record-focus-scroll");
    scrollA.scrollTop = 160;
    await waitFor(() => expect(editorA).not.toHaveAttribute("readonly"));
    await user.clear(editorA);
    await user.type(editorA, "修改后的正文 A");
    await user.click(screen.getByRole("button", { name: "打开记录 B" }));

    expect(await screen.findByDisplayValue("正文 B")).toBeInTheDocument();
    await waitFor(() => {
      expect(notes.get(70)?.contentMarkdown).toBe("修改后的正文 A");
    });

    await user.click(screen.getByRole("button", { name: "打开记录 A" }));
    expect(await screen.findByDisplayValue("修改后的正文 A")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("project-record-focus-scroll").scrollTop).toBe(160);
    });
  });

  it("navigates after a failed background save and retains the failed snapshot", async () => {
    const user = userEvent.setup();
    apiMocks.projectPageGet.mockResolvedValue({
      project,
      records: [
        { ...baseNote, id: 70, title: "记录 A", contentMarkdown: "正文 A", contentHtml: "<p>正文 A</p>" },
        { ...baseNote, id: 80, title: "记录 B", contentMarkdown: "正文 B", contentHtml: "<p>正文 B</p>" },
      ],
      unfinishedTodos: [],
      finishedTodos: [],
      projectDocuments: [],
    });
    const coordinator = new RecordSaveCoordinator({
      workspaceKey: "/tmp/workspace",
      adapter: { persist: vi.fn(async () => { throw new Error("save failed"); }) },
    });

    baseRender(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RecordSaveCoordinatorProvider coordinator={coordinator}>
        <MemoryRouter initialEntries={["/projects/1/records/70"]}>
          <Routes>
            <Route path="/projects/:projectId/records/:noteId" element={<FocusSwitchHarness />} />
          </Routes>
        </MemoryRouter>
        </RecordSaveCoordinatorProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByDisplayValue("正文 A")).not.toHaveAttribute("readonly"));
    await user.click(screen.getByRole("button", { name: "打开记录 B" }));
    await waitFor(() => expect(screen.getByDisplayValue("正文 B")).not.toHaveAttribute("readonly"));
    await waitFor(() => {
      expect(coordinator.getStatus()).toMatchObject({ phase: "error", failedCount: 1 });
    });
    expect(coordinator.getLatestSnapshot("project:1:70")?.committedContent.markdown).toBe(
      "正文 A",
    );
  });
});
