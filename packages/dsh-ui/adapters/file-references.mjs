import { createElement } from 'react';
import { ReferenceChip } from '@deepseek-ai/dsh-client-ui-primitives/client';

const PREFIX = 'mind-file:';
const SOURCE_PROJECTION = /@(mind-source\/[A-Za-z0-9_-]+\/[^\s]+)\n<mind-file-source>[^\n]*<\/mind-file-source>/g;
export function fileReferenceToken(sessionId, path, sourceRef, selection) {
  return PREFIX + JSON.stringify({ sessionId, path, ...(sourceRef ? { sourceRef } : {}), ...(selection ? { selection } : {}) });
}
async function sourceRequest(fetch, operation, file, signal) {
  const rpcId = crypto.randomUUID();
  const method = operation === 'office-selection' ? 'mind/office-selection/prepare' : `mind/source/${operation}`;
  const response = await fetch(`/api/${method}`, { method: 'POST', signal,
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: { request: file } } }) });
  const envelope = await response.json();
  if (!response.ok || !envelope.result?.ok) throw new Error(envelope.result?.error?.message ?? '固定文件来源读取失败');
  return envelope.result.value;
}
export async function resolveFileReference(fetch, sessionId, path, signal) {
  return (await sourceRequest(fetch, 'resolve', { sessionId, path }, signal)).sourceRef;
}
const decode = ref => ref.startsWith(PREFIX) ? JSON.parse(ref.slice(PREFIX.length)) : undefined;
const mentionPath = mention => mention.startsWith('@"') ? mention.slice(2, -1) : mention.slice(1);
export function fixedFileFromPath(path) {
  const match = /(?:^|\/)mind-source\/([A-Za-z0-9_-]+)\//.exec(path);
  if (!match) return undefined;
  const encoded = match[1].replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const sourceRef = JSON.parse(new TextDecoder().decode(bytes));
  return { path: sourceRef.title, sourceRef };
}

// rc.4 exposes pure user-text rules and keyed renderers. Keep the canonical
// source path in the node so a display label never becomes a lookup key.
export const sourceRule = {
  id: 'mindSource', order: 1,
  match(text, from) {
    if (!text.includes('<mind-file-source>', from)) return;
    const labels = new Map();
    const occupied = new Set(Array.from(text.replace(SOURCE_PROJECTION, '').matchAll(/@"([^"\n]+)"/g), m => m[1]));
    for (const match of text.matchAll(SOURCE_PROJECTION)) {
      const path = match[1];
      let sourceRef;
      try { sourceRef = fixedFileFromPath(path).sourceRef; }
      catch { continue; }
      if (typeof sourceRef?.title !== 'string' || !Number.isInteger(sourceRef.fileVersion) || sourceRef.fileVersion <= 0) continue;
      if (!labels.has(path)) {
        const base = sourceRef.title.split(/[\\/]/).at(-1).replaceAll('"', '”') + ' · v' + sourceRef.fileVersion;
        let label = base;
        for (let i = 2; occupied.has(label); i++) label = base + ' (' + i + ')';
        labels.set(path, label);
        occupied.add(label);
      }
      if (match.index >= from) return { id: 'mindSource', start: match.index, end: match.index + match[0].length,
        data: { path, label: labels.get(path) } };
    }
  },
};

export const selectionRule = {
  id: 'mindSelection', order: 1,
  match(text, from) {
    const tokens = /<mind-office-selection>([^\n]*?)<\/mind-office-selection>/g;
    tokens.lastIndex = from;
    for (let match; (match = tokens.exec(text));) {
      let selection;
      try { selection = JSON.parse(match[1]); } catch { continue; }
      if (!selection || typeof selection.selectionId !== 'string' || typeof selection.label !== 'string'
        || typeof selection.text !== 'string' || !['docx', 'xlsx', 'pptx'].includes(selection.format)) continue;
      return { id: 'text', start: match.index, end: match.index + match[0].length,
        data: { text: match[0], display: '【' + selection.label.replace(/[\r\n]/g, ' ') + ' · 选区】' } };
    }
  },
};

export function MindFileReference({ node, interactive, openFile }) {
  const { path, label } = node.data;
  return createElement(ReferenceChip, { appearance: 'file', label, title: label,
    onActivate: interactive ? () => openFile(path) : undefined });
}

export function installFileMessages(ctx, open) {
  ctx.uiConversation.userText.register(sourceRule);
  ctx.uiConversation.userText.register(selectionRule);
  // Mind owns file navigation and version lookup, including ordinary mentions.
  for (const key of ['mindSource', 'file']) {
    ctx.slots.register({ name: 'conversation.user.text.node', key,
      inject: sessionId => ({ openFile: path => open({ ...(fixedFileFromPath(path) ?? { path }), sessionId }) }),
    }, MindFileReference);
  }
}

export function adaptFileReferences(source, fetch, open) {
  const requestSource = (operation, file, signal) => sourceRequest(fetch, operation, file, signal);
  return { ...source,
    async candidates(session, request) {
      return Promise.all((await source.candidates(session, request)).map(async candidate => {
        const value = JSON.parse(candidate.value);
        if (value.kind !== 'file' || value.fileKind !== 'file') return candidate;
        const resolved = await requestSource('resolve', { sessionId: session.sessionId, path: mentionPath(value.mention) }, request.signal);
        return { ...candidate, value: JSON.stringify({ ...value, mindSessionId: session.sessionId, mindSourceRef: resolved.sourceRef }) };
      }));
    },
    onPick(request) {
      const value = JSON.parse(request.candidate.value);
      const { mindSessionId, mindSourceRef, ...original } = value;
      const result = source.onPick({ ...request, candidate: { ...request.candidate, value: JSON.stringify(original) } });
      if (result?.insert && mindSessionId) return { ...result, insert: { ...result.insert, ref: fileReferenceToken(mindSessionId, mentionPath(value.mention), mindSourceRef) } };
      return result;
    },
    openReference(session, request) {
      const file = decode(request.ref);
      if (!file) return source.openReference?.(session, request);
      // A live selection has no standalone path target. Its editor already
      // remains open beside the chat; never turn its label into a file lookup.
      if (file.selection) return true;
      open({ path: file.path, sourceRef: file.sourceRef, sessionId: session.sessionId });
      return true;
    },
    codec: {
      clipboardText(ref) { const file = decode(ref); return file ? `@${file.path}` : source.codec.clipboardText(ref); },
      async serialize(ref, signal) {
        const file = decode(ref);
        if (!file) {
          if (ref.startsWith('@') && !ref.includes('](dsh-session:') && !ref.endsWith('/')) throw new Error('此旧草稿引用尚未固定文件身份，请移除并重新选择文件');
          return source.codec.serialize(ref, signal);
        }
        if (file.selection) return (await requestSource('office-selection', {sessionId:file.sessionId,selectionId:file.selection.selectionId}, signal)).projection;
        if (!file.sourceRef) throw new Error('此旧草稿引用尚未固定文件身份，请移除并重新选择文件');
        return (await requestSource('prepare', file, signal)).projection;
      },
    },
  };
}
