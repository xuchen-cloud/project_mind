import { ConversationWelcome } from "./ConversationWelcome";
import { useModernLayout } from "../../state/layout-mode";
import { FileIcon } from "../document/FileIcon";
import type { AgentSourceRef } from '../../lib/agent-types';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DshConversationHost, insertDshFileReference } from '@project-mind/dsh-ui/adapters';
import { consumeDshFileReference, useDshFileReferences } from '../../lib/dsh-host-events';
import { getErrorMessage } from '../../lib/errors';
import { notifyProjectFilesChanged, openProjectFilePreview } from '../../lib/project-file-navigation';
import { queryKeys } from '../../lib/queryKeys';
import type { AiSettingsSnapshot } from '../../lib/types';
import { dshAssistantApi } from '../../services/dshAssistantApi';
import { dshProjectRunKey, useAgentPanelStore } from '../../state/agent-panel-store';
import { useUiStore } from '../../state/ui-store';
import { Button } from '../../ui/components/Button';
import './project-session-content.css';
import './conversation.css';

export interface ProjectSessionContentProps {
  workspaceRoot: string;
  projectId: number | null;
  sessionId: string;
  visible: boolean;
  focused: boolean;
}

/** Visited Session seats retain composer and reading DOM until their owner changes or the Tab closes. */
export function ProjectSessionContent({ workspaceRoot, projectId, sessionId, visible, focused }: ProjectSessionContentProps) {
  const modern = useModernLayout();
  const queryClient = useQueryClient();
  const subscribe = useCallback((notify: () => void) => queryClient.getQueryCache().subscribe(event => {
    if (event.query.queryKey[0] === queryKeys.aiSettings[0]) notify();
  }), [queryClient]);
  const snapshot = useCallback(() => {
    const settings = queryClient.getQueryData<AiSettingsSnapshot>(queryKeys.aiSettings);
    return JSON.stringify([settings?.bindings, settings?.profiles,
      settings?.aiSecretsUnlocked, settings?.securityMode, settings?.network]);
  }, [queryClient]);
  const fingerprint = useSyncExternalStore(subscribe, snapshot);
  const verifiedConfiguration = useRef<{ scope: string; fingerprint: string } | null>(null);
  const scopeIdentity = JSON.stringify([workspaceRoot, projectId]);
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([workspaceRoot, projectId, sessionId, fingerprint, attempt]);
  const identity = JSON.stringify([workspaceRoot, projectId, sessionId]);
  const [readyIdentity, setReadyIdentity] = useState<string | null>(null);
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const [hostReady, setHostReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [referenceRevision, setReferenceRevision] = useState(0);
  const [referenceError, setReferenceError] = useState<{ id: number; message: string } | null>(null);
  const busy = useAgentPanelStore(state => !!state.runsByProject[dshProjectRunKey(workspaceRoot, projectId)]);
  const ready = readyIdentity === identity && (readyKey === key || busy);
  const pending = useDshFileReferences(state => state.pending.find(item => item.workspaceRoot === workspaceRoot
    && item.projectId === projectId && item.sessionId === sessionId));
  const inserting = useRef(false);
  const current = useRef(key);
  current.current = key;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const openSettings = useUiStore(state => state.openSettings);

  useEffect(() => {
    if (!visible || ready) return;
    let cancelled = false;
    setHostReady(false); setError(null);
    void (async () => {
      const previous = verifiedConfiguration.current;
      const configurationChanged = previous?.scope === scopeIdentity && previous.fingerprint !== fingerprint;
      // Native business APIs own initial readiness; this host only rechecks
      // configuration changes after its first selection, once current work ends.
      if (configurationChanged && !busy) {
        await dshAssistantApi.start(JSON.stringify([workspaceRoot, projectId, fingerprint]), projectId);
        if (cancelled) return;
      }
      await dshAssistantApi.selectSession(sessionId, projectId);
      if (!cancelled) {
        const deferredReview = configurationChanged && busy;
        if (!deferredReview) verifiedConfiguration.current = { scope: scopeIdentity, fingerprint };
        setReadyIdentity(identity); setReadyKey(deferredReview ? null : key);
      }
    })().catch(reason => { if (!cancelled) setError(getErrorMessage(reason, '读取会话失败')); });
    return () => { cancelled = true; };
  }, [visible, ready, busy, key, workspaceRoot, projectId, sessionId, fingerprint, identity, scopeIdentity]);

  const callbacks = useMemo(() => {
    const valid = () => alive.current && current.current === key;
    return {
      onReady: () => { if (valid()) setHostReady(true); },
      onError: (message: string) => { if (valid()) setError(message); },
      onSettings: () => { if (valid()) openSettings('dsh-assistant'); },
      onModelSettings: () => { if (valid()) openSettings('ai-models'); },
      onFileOpen: (path: string, line?: number, sourceRef?: AgentSourceRef) => { if (valid()) openProjectFilePreview(projectId, path, line, sessionId, sourceRef, workspaceRoot); },
      onFilesChanged: () => {
        if (!valid()) return;
        notifyProjectFilesChanged(projectId, workspaceRoot);
        void queryClient.invalidateQueries({ queryKey: projectId === null ? queryKeys.workspacePage : queryKeys.projectPage(projectId) });
      },
    };
  }, [key, projectId, sessionId, workspaceRoot, openSettings, queryClient]);

  useEffect(() => {
    if (!visible || !ready || !hostReady || error || !pending || inserting.current || referenceError?.id === pending.id) return;
    inserting.current = true;
    const insert = pending.selection ? insertDshFileReference(projectId, sessionId, pending.path, pending.sourceRef, pending.selection)
      : insertDshFileReference(projectId, sessionId, pending.path, pending.sourceRef);
    void insert.then(() => {
      consumeDshFileReference(pending.id);
    }).catch(reason => {
      if (alive.current) setReferenceError({ id: pending.id, message: getErrorMessage(reason, '引用文件失败') });
    }).finally(() => {
      inserting.current = false;
      if (alive.current && current.current === key) setReferenceRevision(value => value + 1);
    });
  }, [visible, ready, hostReady, error, pending, projectId, sessionId, key, referenceRevision, referenceError]);

  const retainHost = readyIdentity === identity && (!visible || ready);
  if (!visible && !retainHost) return null;
  return <section className="project-session-content" hidden={!visible} inert={!visible} style={visible ? undefined : { display: "none" }} data-project-session={sessionId} data-focused={visible && focused}>
    {error ? <div role="alert">
      <p>{error}</p>
      <Button size="sm" variant="ghost" onClick={() => openSettings('ai-models')}>模型设置</Button>
      <Button size="sm" onClick={() => { setReadyKey(null); setAttempt(value => value + 1); }}>重试</Button>
    </div>
      : !ready ? <p role="status">正在读取会话…</p> : null}
    {pending && referenceError?.id === pending.id ? <div role="alert">
      <p>引用 {pending.path} 失败：{referenceError.message}</p>
      <Button size="sm" onClick={() => setReferenceError(null)}>重试引用</Button>
    </div> : null}
    {retainHost ? <DshConversationHost welcome={modern ? <ConversationWelcome /> : undefined} FileIcon={FileIcon} projectId={projectId} sessionId={sessionId} focused={visible && focused} {...callbacks} /> : null}
  </section>;
}
