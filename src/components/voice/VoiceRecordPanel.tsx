import { type InfiniteData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, CopyPlus, Pencil, RefreshCw, Search, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import type { VoiceRecordLookup, VoiceTranscriptCursor, VoiceTranscriptPage, VoiceSpeaker, VoiceSpeakerTurn } from "../../lib/voice-types";
import type { ContactRecord } from "../../lib/types";
import { queryKeys } from "../../lib/queryKeys";
import { voiceApi } from "../../services/voiceApi";
import { desktopApi } from "../../services/desktopApi";
import { projectMindApi } from "../../services/projectMindApi";
import { ContactMentionPicker } from "../contact/ContactMentionPicker";
import { Button, IconButton, SearchField, SurfaceCard, TextField } from "../../ui/components";
import { useModernLayout } from "../../state/layout-mode";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "../../ui/shadcn/tabs";
import { HomeSidebarList } from "../home/HomeSidebarList";
import { VoiceMinutesContent, plainMinutes } from "./VoiceMinutesContent";
import { formatTime } from "./voice-time";
import { VoiceTranscriptRows, type TranscriptSpeaker } from "./VoiceTranscriptRows";
import { VoicePlaybackControls, type VoicePlaybackHandle } from "./VoicePlaybackControls";

export interface VoiceRecordPanelProps {
  target: VoiceRecordLookup;
  visible?: boolean;
  sourceTimeMs?: number | null;
  sourceNavigationKey?: string;
  onMinutesCommitted?: () => void;
  onCopyMinutes?: (content: string) => Promise<void>;
}

type SpeakerInterval = { turn: VoiceSpeakerTurn; maxEnd: number; left: SpeakerInterval | null; right: SpeakerInterval | null };

function indexSpeakerTurns(turns: VoiceSpeakerTurn[]): SpeakerInterval | null {
  const sorted = [...turns].sort((a, b) => a.startMs - b.startMs);
  function build(start: number, end: number): SpeakerInterval | null {
    if (start >= end) return null;
    const middle = (start + end) >>> 1;
    const left = build(start, middle);
    const right = build(middle + 1, end);
    const turn = sorted[middle];
    return { turn, left, right, maxEnd: Math.max(turn.endMs, left?.maxEnd ?? 0, right?.maxEnd ?? 0) };
  }
  return build(0, sorted.length);
}

function overlappingSpeakers(node: SpeakerInterval | null, start: number, end: number, ids: Set<number>) {
  if (!node || node.maxEnd <= start) return;
  overlappingSpeakers(node.left, start, end, ids);
  if (node.turn.startMs >= end) return;
  if (node.turn.endMs > start) ids.add(node.turn.speakerId);
  overlappingSpeakers(node.right, start, end, ids);
}

function SpeakerContactSelector({ speaker, busy, compact = false, onLink }: { speaker: VoiceSpeaker; busy: boolean; compact?: boolean; onLink: (contactId: number | null) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ContactRecord | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const contactsQuery = useQuery({
    queryKey: ["voice-speaker-contacts", query],
    queryFn: () => projectMindApi.contactSearch({ query, limit: 5 }),
    enabled: open,
    retry: false,
  });
  async function confirm(contactId: number) {
    if (await onLink(contactId)) { setSelected(null); setOpen(false); }
  }
  return <div className="grid w-full gap-2 text-caption text-text-muted">
    {!compact && speaker.contactId !== null ? <p>{speaker.association === "automatic" ? "自动匹配联系人" : "已关联联系人"}：{speaker.name}</p> : null}
    {speaker.contactId !== null ? <p>修改自定义名称将解除联系人关联。</p> : null}
    {!speaker.voiceprintReady ? <p>声音样本不足，仅关联本次记录</p> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen((current) => !current)} aria-expanded={open}>选择联系人</Button>
      {!selected && speaker.association === "automatic" && speaker.contactId !== null ? <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void confirm(speaker.contactId!)}>{speaker.voiceprintReady ? "确认并记住声音" : "确认关联本次记录"}</Button> : null}
      {speaker.contactId !== null ? <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void onLink(null)}>解除联系人关联</Button> : null}
    </div>
    {open ? <div className="grid gap-2">
      <label className="grid gap-1"><span>搜索已有联系人</span><TextField value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }} /></label>
      {contactsQuery.isError ? <div><p role="alert" className="text-danger">联系人加载失败：{String(contactsQuery.error)}</p><Button type="button" size="sm" variant="secondary" onClick={() => void contactsQuery.refetch()}>重试搜索联系人</Button></div> : <ContactMentionPicker open loading={contactsQuery.isPending} results={contactsQuery.data ?? []} activeIndex={activeIndex} query={query} canCreate={false} onHoverIndex={setActiveIndex} onSelect={setSelected} className="[&_.recommendation-list]:max-h-none! [&_.recommendation-list]:overflow-visible!" />}
      {selected ? <div className="flex flex-wrap items-center gap-2"><span>已选择：{selected.name}</span><Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void confirm(selected.id)}>{speaker.voiceprintReady ? "确认并记住声音" : "确认关联本次记录"}</Button></div> : null}
      {contactsQuery.data?.length === 0 ? <p>可在设置 → 联系人中新增联系人。</p> : null}
    </div> : null}
  </div>;
}

function SpeakerEditor({ speaker, children }: { speaker: VoiceSpeaker; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const editorId = useId();
  return <div className="voice-speaker">
    <div className="voice-speaker__summary">
      <div className="voice-speaker__identity">
        <span className="voice-speaker__name">{speaker.name}</span>
        {speaker.contactId !== null && <span className="text-caption text-text-muted">{speaker.association === "automatic" ? "自动匹配联系人" : "已关联联系人"}</span>}
      </div>
      <Button size="sm" variant="ghost" aria-label={`${open ? "收起" : "编辑"}说话人${speaker.id}`} aria-expanded={open} aria-controls={editorId} onClick={() => setOpen(current => !current)}>
        <Pencil size={14} aria-hidden="true" />{open ? "收起" : "编辑"}
      </Button>
    </div>
    <div id={editorId} className="voice-speaker__editor" data-open={open} aria-hidden={!open} inert={!open}>
      <div className="voice-speaker__editor-inner"><div className="voice-speaker__form">{children}</div></div>
    </div>
  </div>;
}

export function VoiceRecordPanel(props: VoiceRecordPanelProps) {
  return <RecordPanel key={JSON.stringify(props.target)} {...props} />;
}

function RecordPanel({ target: requestedTarget, visible = true, sourceTimeMs, sourceNavigationKey, onMinutesCommitted, onCopyMinutes }: VoiceRecordPanelProps) {
  const queryClient = useQueryClient();
  // The keyed panel owns one target for its entire observation lifetime.
  const [target] = useState(requestedTarget);
  const voiceReads = useMemo(() => ({
    active: false,
    visible: false,
    generation: 0,
    dirty: new Set<string>(),
    draining: new Map<string, Promise<void>>(),
    recoveryProgress: undefined as string | undefined,
    endedSession: null as string | null,
  }), [target]);
  const drainVoiceReads = useCallback(() => {
    if (!voiceReads.active || !voiceReads.visible) return;
    const generation = voiceReads.generation;
    const isCurrent = () => voiceReads.active && voiceReads.generation === generation;
    for (const key of voiceReads.dirty) {
      if (voiceReads.draining.has(key)) continue;
      const filter = { queryKey: [key, target], exact: true };
      const job = (async () => {
        while (isCurrent() && voiceReads.visible && voiceReads.dirty.has(key)) {
          const query = queryClient.getQueryCache().find(filter);
          if (query?.state.fetchStatus === "fetching") {
            // Wait for the actual IPC read even while its observers are disabled.
            // Its failure remains visible in Query state; the dirty read is still due.
            await query.promise?.catch(() => undefined);
          }
          if (!isCurrent() || !voiceReads.visible) return;
          voiceReads.dirty.delete(key);
          await queryClient.invalidateQueries(filter, { cancelRefetch: false });
        }
      })().finally(() => {
        if (isCurrent()) voiceReads.draining.delete(key);
      });
      voiceReads.draining.set(key, job);
    }
  }, [queryClient, target, voiceReads]);
  const refreshAfterVoiceRead = useCallback((key: string) => {
    if (!voiceReads.active) return Promise.resolve();
    voiceReads.dirty.add(key);
    drainVoiceReads();
    return voiceReads.draining.get(key) ?? Promise.resolve();
  }, [drainVoiceReads, voiceReads]);
  useEffect(() => {
    voiceReads.active = true;
    return () => {
      voiceReads.active = false;
      voiceReads.generation++;
      voiceReads.dirty.clear();
      voiceReads.draining.clear();
      voiceReads.recoveryProgress = undefined;
      voiceReads.endedSession = null;
    };
  }, [voiceReads]);
  useEffect(() => {
    voiceReads.visible = visible;
    if (visible) drainVoiceReads();
    return () => { voiceReads.visible = false; };
  }, [drainVoiceReads, visible, voiceReads]);
  const playbackQuery = useQuery({
    queryKey: ["voice-playback", target],
    queryFn: () => voiceApi.playbackGet(target),
    staleTime: 0,
    refetchOnMount: "always",
    enabled: visible,
    refetchInterval: (query) => visible && ["recording", "paused"].includes(query.state.data?.phase ?? "") ? 1_000 : false,
    retry: false,
  });
  const ended = playbackQuery.data?.phase === "ended";
  const recording = ["recording", "paused"].includes(playbackQuery.data?.phase ?? "");
  const diarizationKey = ["voice-diarization", target];
  const diarizationQuery = useQuery({
    queryKey: diarizationKey,
    queryFn: () => voiceApi.diarizationGet(target),
    enabled: visible && ended,
    refetchInterval: (query) => visible && ["pending", "running"].includes(query.state.data?.status ?? "") ? 1_000 : false,
    retry: false,
  });
  const speakerModelQuery = useQuery({
    queryKey: ["voice-diarization-model"],
    queryFn: () => voiceApi.diarizationModelStatusGet(),
    enabled: visible && ended,
    retry: false,
  });
  const [speakerDrafts, setSpeakerDrafts] = useState<Record<number, string>>({});
  const [speakerError, setSpeakerError] = useState<string | null>(null);
  const [speakerBusy, setSpeakerBusy] = useState(false);
  useEffect(() => { setSpeakerDrafts({}); setSpeakerError(null); }, [playbackQuery.data?.sessionId]);
  async function startDiarization() {
    setSpeakerBusy(true);
    setSpeakerError(null);
    try { queryClient.setQueryData(diarizationKey, await voiceApi.diarizationStart(target)); }
    catch (error) { setSpeakerError(error instanceof Error ? error.message : String(error)); }
    finally { setSpeakerBusy(false); }
  }
  async function renameSpeaker(speakerId: number, name: string) {
    const snapshot = diarizationQuery.data;
    if (!snapshot) return;
    const trimmed = name.trim();
    if ([...trimmed].length < 1 || [...trimmed].length > 80) {
      setSpeakerError("说话人名称须为 1–80 个字符");
      return;
    }
    setSpeakerBusy(true);
    setSpeakerError(null);
    try {
      const next = await voiceApi.speakerRename({ target, speakerId, name: trimmed, expectedRevision: snapshot.revision });
      queryClient.setQueryData(diarizationKey, next);
      setSpeakerDrafts((current) => { const nextDrafts = { ...current }; delete nextDrafts[speakerId]; return nextDrafts; });
    } catch (error) {
      setSpeakerError(error instanceof Error ? error.message : String(error));
      await diarizationQuery.refetch();
    } finally { setSpeakerBusy(false); }
  }
  async function linkSpeakerContact(speakerId: number, contactId: number | null) {
    const snapshot = diarizationQuery.data;
    if (!snapshot) return false;
    setSpeakerBusy(true);
    setSpeakerError(null);
    try {
      queryClient.setQueryData(diarizationKey, await voiceApi.speakerLinkContact({ target, speakerId, contactId, expectedRevision: snapshot.revision }));
      setSpeakerDrafts((current) => { const next = { ...current }; delete next[speakerId]; return next; });
      return true;
    } catch (error) {
      setSpeakerError(error instanceof Error ? error.message : String(error));
      await diarizationQuery.refetch();
      return false;
    } finally { setSpeakerBusy(false); }
  }
  useEffect(() => {
    const current = playbackQuery.data;
    if (current?.phase === "ended" && voiceReads.endedSession !== current.sessionId) {
      voiceReads.endedSession = current.sessionId;
      // The first ended observation can follow a minutes read from before
      // voice_end enqueued final minutes, just like a recording -> ended change.
      for (const key of ["voice-transcript", "voice-minutes", "voice-recovery"]) {
        void refreshAfterVoiceRead(key);
      }
    }
  }, [playbackQuery.data?.phase, playbackQuery.data?.sessionId, refreshAfterVoiceRead, voiceReads]);
  const [totalMs, setTotalMs] = useState(0);
  const [ready, setReady] = useState(false);
  const playbackRef = useRef<VoicePlaybackHandle | null>(null);
  const onPlaybackAvailability = useCallback((available: boolean, duration: number) => {
    setReady(available);
    setTotalMs(duration);
  }, []);
  const modern = useModernLayout();
  const [classicOpen, setTranscriptOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState(true);
  const [search, setSearch] = useState<string | null>(null);
  const [citation, setCitation] = useState<number | null>(null);
  const active = selected ?? (recording ? "transcript" : "minutes");
  const transcriptOpen = modern ? expanded && active === "transcript" : classicOpen;
  const searchButton = useRef<HTMLButtonElement>(null);
  const transcriptTab = useRef<HTMLButtonElement>(null);
  const transcriptScroll = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const listener = useRef<((ms: number) => void) | null>(null);
  const onPositionChange = useCallback((ms: number) => {
    position.current = ms;
    listener.current?.(ms);
  }, []);
  const detailsId = useId();
  const transcriptId = useId();
  const [minutesError, setMinutesError] = useState<string | null>(null);
  const [generatingMinutes, setGeneratingMinutes] = useState(false);
  const [copyingMinutes, setCopyingMinutes] = useState(false);
  useEffect(() => { setGeneratingMinutes(false); }, [voiceReads]);
  const lastMinutesVersion = useRef<number | null>(null);
  const lastCommittedMinutes = useRef<{ sessionId: string; version: number } | null>(null);
  const minutesQuery = useQuery({
    queryKey: ["voice-minutes", target],
    queryFn: () => voiceApi.minutesGet(target),
    staleTime: 0,
    refetchOnMount: "always",
    enabled: visible,
    refetchInterval: (query) => !visible ? false : ["pending", "running"].includes(query.state.data?.status ?? "") ? 500 : recording ? 5_000 : false,
    retry: false,
  });
  const minutesBusy = generatingMinutes || ["pending", "running"].includes(minutesQuery.data?.status ?? "");
  const preview = minutesQuery.data?.status === "running" && minutesQuery.data.preview;
  const displayedMinutes = preview || minutesQuery.data?.content;
  useEffect(() => {
    const version = minutesQuery.data?.version;
    if (version == null) return;
    if (lastMinutesVersion.current !== null && version > lastMinutesVersion.current) {
      void queryClient.invalidateQueries({ queryKey: target.scope === "workspace" ? queryKeys.workspacePage : queryKeys.projectPage(target.projectId) });
    }
    lastMinutesVersion.current = version;
  }, [minutesQuery.data?.version, queryClient, target]);
  useEffect(() => {
    const snapshot = minutesQuery.data;
    if (!snapshot?.version || !onMinutesCommitted) return;
    if (lastCommittedMinutes.current?.sessionId === snapshot.sessionId
      && lastCommittedMinutes.current.version >= snapshot.version) return;
    lastCommittedMinutes.current = { sessionId: snapshot.sessionId, version: snapshot.version };
    onMinutesCommitted();
  }, [minutesQuery.data, onMinutesCommitted]);
  const recoveryQuery = useQuery({
    queryKey: ["voice-recovery", target],
    queryFn: () => voiceApi.recoveryGet(target),
    staleTime: 0,
    refetchOnMount: "always",
    enabled: visible && !!playbackQuery.data,
    refetchInterval: (query) => visible && (recording || query.state.data?.some(gap => ["waiting", "pending", "running"].includes(gap.status))) ? 5_000 : false,
    retry: false,
  });
  const recoveryProgress = recoveryQuery.data?.map(gap => `${gap.id}:${gap.cursorMs}:${gap.status === "ready"}`).join(",");
  const hasRecoveredTranscript = recoveryQuery.data?.some(gap => gap.status === "ready" || gap.cursorMs > gap.startMs) ?? false;
  useEffect(() => {
    if (recoveryProgress === undefined) return;
    const previous = voiceReads.recoveryProgress;
    voiceReads.recoveryProgress = recoveryProgress;
    if (previous === recoveryProgress) return;
    if (recoveryProgress) void refreshAfterVoiceRead("voice-transcript");
    // Every committed recovery batch can enqueue minutes, including a first
    // snapshot that already completed before this panel observed the task.
    if (previous !== undefined || hasRecoveredTranscript) {
      void refreshAfterVoiceRead("voice-minutes");
    }
  }, [recoveryProgress, hasRecoveredTranscript, refreshAfterVoiceRead, voiceReads]);
  // Start at the exact cited millisecond, even beyond the first page. Keep
  // ordinary history (and its live append cursor) in its own query.
  const from = modern ? citation : null;
  const transcriptQuery = useInfiniteQuery({
    queryKey: from == null ? ["voice-transcript", target] : ["voice-transcript", target, from],
    initialPageParam: (from == null ? null : { startMs: from, id: "" }) as VoiceTranscriptCursor | null,
    queryFn: async ({ pageParam }) => {
      const page = await voiceApi.transcriptList({ target, after: pageParam, limit: 100 });
      if (!page) throw new Error("语音记录不存在");
      return page;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: transcriptOpen && visible,
    retry: false,
  });

  // Once history reaches its end, continue from the last actual segment rather
  // than refetching all loaded pages. Keep manual history pagination intact.
  const liveTranscriptQuery = useQuery({
    queryKey: ["voice-transcript-live", target],
    queryFn: async () => {
      const key = ["voice-transcript", target];
      const base = queryClient.getQueryData<InfiniteData<VoiceTranscriptPage, VoiceTranscriptCursor | null>>(key);
      if (!base || queryClient.isFetching({ queryKey: key, exact: true })) return null;
      const last = base.pages[base.pages.length - 1];
      if (!last || last.nextCursor) return null;
      const segment = last.segments[last.segments.length - 1];
      const after = segment ? { startMs: segment.startMs, id: segment.id } : null;
      const page = await voiceApi.transcriptList({ target, after, limit: 100 });
      if (!page) throw new Error("语音记录不存在");
      if (queryClient.getQueryData(key) !== base) return null;
      if (page.segments.length) {
        const combined = [...last.segments, ...page.segments];
        const full = combined.slice(0, 100);
        const rest = combined.slice(100);
        const boundary = full[full.length - 1];
        const cursor = { startMs: boundary.startMs, id: boundary.id };
        queryClient.setQueryData(key, {
          pages: [...base.pages.slice(0, -1),
            { segments: full, nextCursor: rest.length ? cursor : page.nextCursor },
            ...(rest.length ? [{ segments: rest, nextCursor: page.nextCursor }] : [])],
          pageParams: [...base.pageParams, ...(rest.length ? [cursor] : [])],
        });
      }
      return null;
    },
    enabled: from == null && transcriptOpen && visible && recording && !!transcriptQuery.data && !transcriptQuery.hasNextPage,
    refetchInterval: from == null && transcriptOpen && visible && recording ? 1_000 : false,
    retry: false,
  });

  const segments = useMemo(() => transcriptQuery.data?.pages.flatMap(page => page.segments) ?? [], [transcriptQuery.data?.pages]);
  const speakerIndex = useMemo(() => indexSpeakerTurns(diarizationQuery.data?.turns ?? []), [diarizationQuery.data?.turns]);
  const speakerLabels = useMemo(() => {
    const labels = new Map<string, TranscriptSpeaker>();
    if (diarizationQuery.data?.status !== "ready") return labels;
    for (const segment of segments) {
      const ids = new Set<number>();
      overlappingSpeakers(speakerIndex, segment.startMs, segment.endMs, ids);
      const speakers = diarizationQuery.data.speakers.filter(speaker => ids.has(speaker.id));
      labels.set(segment.id, {
        key: speakers.map(speaker => speaker.id).join(","),
        name: speakers.map(speaker => speaker.name).join("、") || "未确定",
      });
    }
    return labels;
  }, [segments, speakerIndex, diarizationQuery.data?.speakers, diarizationQuery.data?.status]);

  if (playbackQuery.isError && !playbackQuery.data) return <section aria-label="录音播放">
    <p role="alert" className="text-caption text-danger">录音加载失败：{String(playbackQuery.error)}</p>
    <Button type="button" size="sm" variant="secondary" onClick={() => void playbackQuery.refetch()}>重新读取录音</Button>
  </section>;
  if (playbackQuery.isLoading || !playbackQuery.data) return null;

  const seek = (next: number) => playbackRef.current?.seek(next);

  const generateMinutes = async () => {
    const observation = voiceReads;
    setGeneratingMinutes(true);
    setMinutesError(null);
    try {
      await voiceApi.minutesGenerate({ target, requestId: crypto.randomUUID() });
      await refreshAfterVoiceRead("voice-minutes");
    } catch (error) {
      if (observation.active) setMinutesError(error instanceof Error ? error.message : String(error));
    } finally {
      if (observation.active) setGeneratingMinutes(false);
    }
  };

  const retryRecovery = async () => {
    const observation = voiceReads;
    try {
      await voiceApi.recoveryRetry(target);
      await refreshAfterVoiceRead("voice-recovery");
    } catch (error) {
      if (observation.active) setMinutesError(String(error));
    }
  };

  const retryWithCurrentCredential = async () => {
    const observation = voiceReads;
    try {
      const profile = (await voiceApi.settingsGet()).speechProfile;
      if (!observation.active) return;
      if (profile?.kind !== "paraformer" || profile.credentialProfileId == null) {
        throw new Error("请先在语音设置中选择 Paraformer 引擎和凭据，再重试补转写。");
      }
      if (!await desktopApi.confirm("将使用当前语音设置中所选的 Paraformer 凭据上传缺失区间的原音并补转写。已有转写会保留。是否继续？", "更换补转写凭据")) return;
      if (!observation.active) return;
      await voiceApi.recoveryRetry(target, profile.credentialProfileId);
      await refreshAfterVoiceRead("voice-recovery");
    } catch (error) {
      if (observation.active) setMinutesError(error instanceof Error ? error.message : String(error));
    }
  };

  const copyMinutes = async () => {
    if (!onCopyMinutes || !minutesQuery.data?.content) return;
    setCopyingMinutes(true);
    setMinutesError(null);
    try {
      await onCopyMinutes(plainMinutes(minutesQuery.data.content));
    } catch (error) {
      setMinutesError(error instanceof Error ? error.message : String(error));
    } finally {
      setCopyingMinutes(false);
    }
  };

  const speakers = ended ? <section aria-label="说话人区分" className={modern ? "voice-speakers" : "mt-4 border-t border-border pt-3"}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      {!modern && <h3 className="text-body font-medium text-text">说话人</h3>}
      {!diarizationQuery.isPending && (!diarizationQuery.data || ["not_started", "failed"].includes(diarizationQuery.data.status)) ? (
        speakerModelQuery.data?.ready ? <Button size="sm" variant="secondary" disabled={speakerBusy} onClick={() => void startDiarization()}>{speakerBusy ? "提交中…" : diarizationQuery.data?.status === "failed" ? "重试说话人区分" : "开始区分说话人"}</Button>
          : <p className="mt-2 text-caption text-text-muted">请前往设置 → 语音记录，下载并启用说话人区分。</p>
      ) : null}
    </div>
    {diarizationQuery.isPending ? <p className="mt-2 text-caption text-text-muted">正在读取说话人状态…</p> : null}
    {["pending", "running"].includes(diarizationQuery.data?.status ?? "") ? <p role="status" className="mt-2 text-caption text-text-muted">{diarizationQuery.data?.status === "running" ? "正在本地区分说话人…" : "等待本地区分说话人（本地转写优先）"}</p> : null}
    {diarizationQuery.data?.status === "ready" ? <div className="mt-2 grid gap-2">
      {diarizationQuery.data.speakers.length === 0 ? <p className="text-caption text-text-muted">未检测到说话人</p> : null}
      {!modern && <p className="text-caption text-text-muted">名称用于此录音的全部转写标签，不修改原始转写；一段可能包含多位说话人。</p>}
      {diarizationQuery.data.speakers.map((speaker) => {
        const form = <>
          <label className="grid gap-1 text-caption text-text-muted"><span>说话人{speaker.id}的名称</span><TextField value={speakerDrafts[speaker.id] ?? speaker.name} onChange={(event) => setSpeakerDrafts((current) => ({ ...current, [speaker.id]: event.target.value }))} /></label>
          <Button size="sm" variant="secondary" disabled={speakerBusy || speakerDrafts[speaker.id] === undefined} onClick={() => void renameSpeaker(speaker.id, speakerDrafts[speaker.id] ?? speaker.name)} aria-label={`保存说话人${speaker.id}`}>{modern ? "保存" : `保存说话人${speaker.id}`}</Button>
          <SpeakerContactSelector speaker={speaker} busy={speakerBusy} compact={modern} onLink={(contactId) => linkSpeakerContact(speaker.id, contactId)} />
        </>;
        const key = `${diarizationQuery.data?.sessionId}:${speaker.id}`;
        return modern ? <SpeakerEditor key={key} speaker={speaker}>{form}</SpeakerEditor>
          : <div key={key} className="voice-speaker flex flex-wrap items-end gap-2">{form}</div>;
      })}
    </div> : null}
    {speakerError || diarizationQuery.data?.error || diarizationQuery.error || speakerModelQuery.error ? <p role="alert" className="mt-2 text-caption text-danger">{speakerError || diarizationQuery.data?.error || String(diarizationQuery.error ?? speakerModelQuery.error)}</p> : null}
    {diarizationQuery.isError ? <Button size="sm" variant="secondary" onClick={() => void diarizationQuery.refetch()}>重新读取说话人状态</Button> : null}
  </section> : null;
  const transcript = <>
    {playbackQuery.data?.recognitionError ? <p role="alert" className="mb-2 text-caption text-danger">本次录音的转写曾中断，可能缺少部分内容。{playbackQuery.data.recognitionError}</p> : null}
    {transcriptQuery.isPending ? <p className="text-body text-text-muted">正在加载转写…</p> : null}
    {liveTranscriptQuery.isError ? <p role="alert" className="text-body text-danger">转写更新失败：{String(liveTranscriptQuery.error)}</p> : null}
    {transcriptQuery.isError ? <p role="alert" className="text-body text-danger">转写加载失败：{String(transcriptQuery.error)}</p> : null}
    {!transcriptQuery.isPending && !transcriptQuery.isError && segments.length === 0 ? (
      <p className="text-body text-text-muted">暂无转写。</p>
    ) : null}
    {modern ? <VoiceTranscriptRows segments={segments} labels={speakerLabels} query={search ?? ""}
      availableMs={ready ? totalMs : -1} position={position} listener={listener} seek={seek} /> : (
      <ol className="grid gap-1">
        {segments.map((segment) => (
          <li key={segment.id}>
            <Button variant="layout" size="layout" type="button" className="w-full min-w-0 whitespace-normal rounded-[var(--radius-6)] px-2 py-1.5 text-left [overflow-wrap:anywhere] text-body text-text hover:bg-bg-hover disabled:cursor-not-allowed disabled:text-text-muted"
              disabled={!ready || segment.startMs > totalMs}
              onClick={() => seek(segment.startMs)}
              title={segment.startMs > totalMs ? "对应音频尚不可用" : undefined}>
              <span className="mr-2 font-mono text-caption tabular-nums text-text-muted">{formatTime(segment.startMs)}</span>
              {diarizationQuery.data?.status === "ready" ? <span className="mr-2 text-caption text-text-muted">{speakerLabels.get(segment.id)?.name}</span> : null}
              {segment.text}
            </Button>
          </li>
        ))}
      </ol>
    )}
    {transcriptQuery.hasNextPage ? (
      <Button type="button" size="sm" variant="secondary" className="mt-2"
        disabled={transcriptQuery.isFetchingNextPage}
        onClick={() => void transcriptQuery.fetchNextPage()}>
        {transcriptQuery.isFetchingNextPage ? "加载中…" : "加载更多"}
      </Button>
    ) : null}
  </>;

  const player = (
    <VoicePlaybackControls ref={playbackRef} sessionId={playbackQuery.data.sessionId} chunks={playbackQuery.data.chunks}
      visible={visible} sourceTimeMs={sourceTimeMs} sourceNavigationKey={sourceNavigationKey} onAvailability={onPlaybackAvailability} onPositionChange={modern ? onPositionChange : undefined} />
  );

  function openCitation(ms: number) {
    if (transcriptScroll.current) transcriptScroll.current.scrollTop = 0;
    setCitation(ms);
    setSearch(null);
    setSelected("transcript");
    if (ready && ms <= totalMs) seek(ms);
    transcriptTab.current?.focus({ preventScroll: true });
  }

  const minutesFailure = minutesError || minutesQuery.data?.error || minutesQuery.error;
  const toggleSearch = () => {
    if (search !== null) searchButton.current?.focus();
    setSearch(search === null ? "" : null);
  };
  return (
    <SurfaceCard as="section" subtle aria-label="录音播放" className="voice-record-panel min-w-0 classic:rounded-[var(--radius-10)] classic:p-4">
      {!modern ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-body font-medium text-text">
            <Volume2 size={16} className="text-accent" />
            录音
          </h2>
          <span className="text-caption text-text-muted">
            {playbackQuery.data.phase === "ended" ? playbackQuery.data.captureWarning ? "部分原音已保存" : "已保存" : "录制尚未结束"}
          </span>
        </div>
      ) : !ended ? <p className="mb-2 text-caption text-text-muted">录制尚未结束</p> : null}
      {playbackQuery.data.captureWarning ? <p role="alert" className="mb-2 text-caption text-danger">原音可能不完整：{playbackQuery.data.captureWarning}</p> : null}
      {playbackQuery.isError ? <p role="alert" className="mb-2 text-caption text-danger">录音刷新失败：{String(playbackQuery.error)}</p> : null}
      {recoveryQuery.isError ? <p role="alert" className="mb-2 text-caption text-danger">补转写状态读取失败：{String(recoveryQuery.error)}</p> : null}
      {recoveryQuery.data?.some(gap => gap.status !== "ready") ? (
        <div className="mb-3 text-caption text-text-muted" role="status">
          {recoveryQuery.data.filter(gap => gap.status !== "ready").map(gap => (
            <p key={gap.id}>
              {formatTime(gap.startMs)}–{gap.endMs === null ? "录制中" : formatTime(gap.endMs)}：
              {gap.status === "running" ? "正在补转写" : gap.status === "failed" ? "补转写失败" : "等待补转写（实时录音优先）"}
              {gap.cursorMs > gap.startMs ? `，已补至 ${formatTime(gap.cursorMs)}` : ""}
              {gap.error && gap.status !== "running" ? `：${gap.error}` : ""}
            </p>
          ))}
          {recoveryQuery.data.some(gap => gap.status === "failed" && gap.credentialMissing) ? (
            <Button variant="ghost" onClick={() => void retryWithCurrentCredential()}>使用当前所选 Paraformer 凭据重试</Button>
          ) : recoveryQuery.data.some(gap => gap.status === "failed") ? (
            <Button variant="ghost" onClick={() => void retryRecovery()}>重试补转写</Button>
          ) : null}
        </div>
      ) : null}
      {modern ? <>
        <div className="voice-reader__player">
          <div className="min-w-0">{player}</div>
          <IconButton type="button" size="sm" title={expanded ? "收起录音详情" : "展开录音详情"}
            aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
            <ChevronDown size={16} aria-hidden="true" />
          </IconButton>
        </div>
        {minutesFailure ? <p role="alert" className="mt-2 text-caption text-danger">{String(minutesFailure)}</p> : null}
        <div id={detailsId} className="voice-reader__details" inert={!expanded} aria-hidden={!expanded}>
          <Tabs value={active} onValueChange={setSelected} className="voice-reader">
            <div className="voice-reader__bar">
              <TabsList variant="line" aria-label="录音详情">
                <TabsTrigger value="minutes">会议纪要</TabsTrigger>
                <TabsTrigger value="transcript" ref={transcriptTab}>转写原文</TabsTrigger>
                {ended && <TabsTrigger value="speakers">说话人</TabsTrigger>}
              </TabsList>
              <div className="flex items-center">
                {active === "minutes" && displayedMinutes && !minutesBusy && <>
                  {onCopyMinutes && <IconButton type="button" size="sm" title={copyingMinutes ? "复制中…" : "复制到正文"}
                    disabled={copyingMinutes} onClick={() => void copyMinutes()}><CopyPlus size={15} /></IconButton>}
                  <IconButton type="button" size="sm" title="重新生成纪要和标题" onClick={() => void generateMinutes()}><RefreshCw size={14} /></IconButton>
                </>}
                {active === "transcript" && <IconButton ref={searchButton} type="button" size="sm"
                  title={search === null ? "搜索原文" : "关闭搜索"} aria-expanded={search !== null} onClick={toggleSearch}>
                  {search === null ? <Search size={15} /> : <X size={15} />}
                </IconButton>}
              </div>
            </div>
            <TabsContent value="minutes" forceMount hidden={active !== "minutes"}>
              <HomeSidebarList label="会议纪要内容" keyboardScroll>
                {minutesBusy && <p role="status" className="mb-2 text-caption text-text-muted">正在生成纪要…</p>}
                {displayedMinutes ? <VoiceMinutesContent content={displayedMinutes} onCitation={preview ? undefined : openCitation} />
                  : minutesQuery.isPending ? <p className="text-body text-text-muted">正在读取纪要…</p>
                  : !minutesBusy && <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-body text-text-muted">根据转写原文生成纪要和标题。</p>
                    <Button type="button" size="sm" onClick={() => void generateMinutes()}>生成纪要</Button>
                  </div>}
              </HomeSidebarList>
            </TabsContent>
            <TabsContent value="transcript" className="voice-reader__transcript" forceMount hidden={active !== "transcript"}>
              {search !== null && <SearchField autoFocus aria-label="搜索原文" placeholder={transcriptQuery.hasNextPage || from != null ? "搜索已加载的原文" : "搜索原文"}
                value={search} onChange={event => {
                  if (transcriptScroll.current) transcriptScroll.current.scrollTop = 0;
                  setSearch(event.target.value);
                }}
                onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); toggleSearch(); } }} />}
              {from != null && <div className="voice-reader__source">
                <span>{formatTime(from)} 起{!ready || from > totalMs ? " · 对应音频尚不可用" : ""}</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => setCitation(null)}>查看全部原文</Button>
              </div>}
              <HomeSidebarList key={from ?? "all"} label="语音转写" scrollRef={transcriptScroll} keyboardScroll>{transcript}</HomeSidebarList>
            </TabsContent>
            {ended && <TabsContent value="speakers" forceMount hidden={active !== "speakers"}>
              <HomeSidebarList label="说话人设置" keyboardScroll>{speakers}</HomeSidebarList>
            </TabsContent>}
          </Tabs>
        </div>
      </> : <>
        {player}
        {speakers}
        <section aria-label="会议纪要" className="mt-4 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-body font-medium text-text">会议纪要</h3>
            <div className="flex flex-wrap items-center gap-2">
              {onCopyMinutes && minutesQuery.data?.content && !minutesBusy ? <Button type="button" size="sm" variant="secondary" disabled={copyingMinutes}
                onClick={() => void copyMinutes()}>{copyingMinutes ? "复制中…" : "复制到正文"}</Button> : null}
              <Button type="button" size="sm" variant="secondary" disabled={minutesBusy}
                onClick={() => void generateMinutes()}>{generatingMinutes ? "提交中…" : "生成纪要"}</Button>
            </div>
          </div>
          {minutesQuery.data?.status === "pending" || minutesQuery.data?.status === "running" ?
            <p className="mt-2 text-caption text-text-muted">正在生成纪要…</p> : null}
          {minutesError || minutesQuery.data?.error || minutesQuery.error ?
            <p role="alert" className="mt-2 text-caption text-danger">{minutesError || minutesQuery.data?.error || String(minutesQuery.error)}</p> : null}
          {displayedMinutes ? (
            <div className="mt-3 grid min-w-0 gap-3 text-body text-text [overflow-wrap:anywhere]">{plainMinutes(displayedMinutes).split(/\n(?=## )/).map((section) => {
              const [heading, ...body] = section.trim().split("\n");
              return <div key={heading}><h4 className="font-medium">{heading.replace(/^## /, "")}</h4><p className="mt-1 whitespace-pre-wrap text-text-muted">{body.join("\n").trim()}</p></div>;
            })}</div>
          ) : minutesBusy ? null : <p className="mt-2 text-body text-text-muted">暂无会议纪要。选择文本模型后，可从最终转写生成纪要和 AI 标题。</p>}
        </section>
        <div className="mt-4 border-t border-border pt-3">
          <Button type="button" size="sm" variant="ghost" aria-label="转写" trailingIcon={transcriptOpen ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />} aria-expanded={transcriptOpen} aria-controls={transcriptId}
            onClick={() => setTranscriptOpen((current) => !current)}>
            转写
          </Button>
          {transcriptOpen ? (
            <div id={transcriptId} role="region" className="mt-3 min-w-0" aria-label="语音转写">
              {transcript}
            </div>
          ) : null}
        </div>
      </>}
    </SurfaceCard>
  );
}
