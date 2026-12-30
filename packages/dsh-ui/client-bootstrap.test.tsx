import { afterAll, expect, it, vi } from 'vitest';
import { Profiler, isValidElement } from 'react';
import { act, cleanup, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { HostPortalProvider } from './adapters/host-portal';
import * as chat from './upstream/client/ui-chat/src/client/index';
import * as trajectory from './upstream/client/ui-trajectory/src/client/index';
import * as commands from './upstream/client/ui-commands/src/client/index';
import * as permissions from './upstream/client/ui-permission-presets/src/client/index';
import type { ClientWorkspaceModel } from './upstream/api/workspace-controller/src/client/model';

const fixture = vi.hoisted(() => {
  // Capture timing calls. vitest.profiler.config.mjs enables the module-level
  // ReactDOM timing gate before the shared setup imports ReactDOM.
  vi.resetModules();
  const measureDescriptor = Object.getOwnPropertyDescriptor(performance, 'measure');
  const stampDescriptor = Object.getOwnPropertyDescriptor(console, 'timeStamp');
  const measure = vi.fn();
  // Lexical restores persisted drafts and scrolls selections; jsdom has no geometry.
  const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  Object.defineProperty(performance, 'measure', { configurable: true, value: measure });
  Object.defineProperty(console, 'timeStamp', { configurable: true, value: vi.fn() });
  return { measure, measureDescriptor, stampDescriptor, rangeRect,
  calls: [] as string[],
  rpcRequests: [] as any[],
  pending: new Set<() => void>(),
  streams: new Set<AbortSignal>(),
  closed: vi.fn(),
  catalog: false,
  modelsReady: false,
  sessionIds: undefined as string[] | undefined,
  dual: false,
  followReleases: new Map<string, () => void>(),
  blank: false,
  title: undefined as string | undefined,
  emitEvent: undefined as ((frame: unknown) => void) | undefined,
  opens: [] as { endpoint: string; payload: unknown }[],
  releaseFollow: undefined as (() => void) | undefined,
  workspaceOpen: undefined as ((signal: AbortSignal) => AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>) | undefined,
};
});
afterAll(() => {
  if (fixture.rangeRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', fixture.rangeRect); else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  if (fixture.measureDescriptor) Object.defineProperty(performance, 'measure', fixture.measureDescriptor); else Reflect.deleteProperty(performance, 'measure');
  if (fixture.stampDescriptor) Object.defineProperty(console, 'timeStamp', fixture.stampDescriptor); else Reflect.deleteProperty(console, 'timeStamp');
});

// Only the physical carrier is replaced. Connection, gateway, generated Remote
// contributions, Cordis and every UI plugin run their original implementations.
vi.mock('./adapters/transport.mjs', async () => {
  const { createWebConnectionRpc } = await import('./upstream/client/connection/src/client/rpc');
  return { createTauriTransport: () => {
    const fetch = vi.fn((input: string | URL, init: RequestInit) => {
      fixture.calls.push(String(input));
      if (String(input).endsWith('/mind/source/resolve')) {
        const request = JSON.parse(String(init.body));
        const { path } = request.payload.args.request;
        return Promise.resolve(new Response(JSON.stringify({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value: { sourceRef: { object: { workspaceId: 'fixture', scope: { kind: 'project', projectId: 7 }, kind: 'file', id: path }, revision: 'sha256:fixture', fileVersion: 1, recordVersion: null, blockId: null, locator: null, title: path, excerpt: '' } } } }), { headers: { 'content-type': 'application/json' } }));
      }
      if (fixture.modelsReady && String(input).endsWith('/models/catalog')) {
        const { rpcId } = JSON.parse(String(init.body));
        const value = {
          default: { provider: 'local', model: 'test' },
          groups: [{ id: 'local', name: 'Local', models: [{ id: 'test', name: 'Test' }] }],
          failures: [],
        };
        return Promise.resolve(Response.json({ type: 'server-response', rpcId, result: { ok: true, value } }));
      }
      if (fixture.catalog && String(input).endsWith('/session/prompt')) {
        const request = JSON.parse(String(init.body));
        return Promise.resolve(new Response(JSON.stringify({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value: { accepted: true } } }), { headers: { 'content-type': 'application/json' } }));
      }
      if (fixture.catalog && String(input).endsWith('/commands/list')) {
        const request = JSON.parse(String(init.body));
        return Promise.resolve(new Response(JSON.stringify({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value: [] } }), { headers: { 'content-type': 'application/json' } }));
      }
      if (fixture.catalog && String(input).endsWith('/session/cancel')) {
        const request = JSON.parse(String(init.body)); fixture.rpcRequests.push(request);
        return Promise.resolve(new Response(JSON.stringify({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value: { accepted: true } } }), { headers: { 'content-type': 'application/json' } }));
      }
      if (fixture.catalog && /api\/session\/(list|projections)$/.test(String(input))) {
        const request = JSON.parse(String(init.body));
        const projections = { asOfSeq: -1, values: { sessionListMetadata: { blank: fixture.blank, lastPromptAt: fixture.blank ? null : 1 } } };
        const value = String(input).endsWith('/list')
          ? { items: fixture.sessionIds ? fixture.sessionIds.map(sessionId => ({ agentAvailable: true, sessionId, updatedAt: 1, running: false, blank: false, cwd: '/fixture/project' })) : [ ...(fixture.dual ? [{ agentAvailable: true, sessionId: 'second-session', updatedAt: 1, running: false, blank: false, cwd: '/fixture/project' }] : []), { agentAvailable: true, sessionId: 'fixture-session', updatedAt: 1, running: false, blank: fixture.blank, cwd: '/fixture/project', ...(fixture.title === undefined ? {} : { projections: { kind: 'sequenced', asOfSeq: 0, values: { title: fixture.title } } }) }] }
          : projections;
        return Promise.resolve(new Response(JSON.stringify({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value } }), { headers: { 'content-type': 'application/json' } }));
      }
      return new Promise<Response>((_resolve, reject) => {
        const cancel = () => {
          fixture.pending.delete(cancel);
          init.signal?.removeEventListener('abort', cancel);
          reject(new DOMException('Fixture carrier disposed', 'AbortError'));
        };
        fixture.pending.add(cancel);
        init.signal?.addEventListener('abort', cancel, { once: true });
        if (init.signal?.aborted) cancel();
      });
    });
    const open = async function* (endpoint: string, payload: unknown, signal: AbortSignal) {
      fixture.streams.add(signal);
      fixture.opens.push({ endpoint, payload });
      try {
        // Real gateway readiness frame; domain baselines and initial unary RPC
        // intentionally remain pending to verify bootstrap does not need a server.
        if (endpoint === '$events') {
          const frames: unknown[] = [];
          let wake: (() => void) | undefined;
          const abort = () => wake?.();
          signal.addEventListener('abort', abort);
          fixture.emitEvent = frame => { frames.push(frame); wake?.(); };
          try {
            yield { type: 'ready', clientId: 'bootstrap-fixture', host: { home: '/fixture/home' } };
            while (!signal.aborted) {
              if (frames.length === 0) await new Promise<void>(resolve => { wake = resolve; if (signal.aborted) resolve(); });
              wake = undefined;
              if (!signal.aborted && frames.length > 0) yield frames.shift();
            }
          } finally { signal.removeEventListener('abort', abort); fixture.emitEvent = undefined; }
          return;
        }
        if (endpoint === 'remoteAccess/follow') yield { type: 'baseline', owner: true };
        if (endpoint === 'sessionStatus/follow') yield { type: 'baseline', items: [] };
        if (endpoint === 'workspace/follow' && fixture.workspaceOpen) {
          yield* await fixture.workspaceOpen(signal);
          return;
        }
        if (fixture.catalog && endpoint === 'session/control') yield { type: 'baseline', value: { projections: {} } };
        if (fixture.catalog && endpoint === 'session/follow') {
          await new Promise<void>(resolve => {
            fixture.releaseFollow = resolve;
            fixture.followReleases.set((payload as any).args.request.address.sessionId, resolve);
            if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true });
          });
          if (signal.aborted) return;
          yield { type: 'snapshot', header: { version: 1, id: (payload as any).args.request.address.sessionId, createdAt: 1, isSeeded: false, cwd: '/fixture/project' },
            cursor: -1, records: [], hasMore: false, projections: { asOfSeq: -1, values: { sessionListMetadata: { blank: fixture.blank, lastPromptAt: fixture.blank ? null : 1 } } },
            assistantStream: { revision: 0 } };
        }
        await new Promise<void>(resolve => {
          if (signal.aborted) return resolve();
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      } finally { fixture.streams.delete(signal); }
    };
    return {
      fetch, rpc: createWebConnectionRpc(fetch, open),
      async close() { fixture.closed(); for (const cancel of [...fixture.pending]) cancel(); },
    };
  } };
});
import { createDshClient } from './adapters/client.jsx';
import { DshConversationHost, disposeDshClients, insertDshFileReference } from './adapters/index.jsx';

it('resolves the original graph with active chat, trajectory, commands and permissions before initial server replies', async () => {
  fixture.calls.length = 0; fixture.closed.mockClear();
  const errors = vi.spyOn(console, 'error');
  // FontFaceSet is a browser EventTarget absent from jsdom's layout-free DOM.
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  const client = await createDshClient(7);
  try {
    const ctx = client.ctx;
    expect(isValidElement(ctx)).toBe(false);
    expect(Object.getOwnPropertyDescriptor(ctx, '$$typeof')).toMatchObject({ value: undefined, enumerable: false });
    const probe = ctx.plugin(() => {});
    await probe.await();
    const child = probe.ctx.extend({});
    expect(probe.ctx.$$typeof).toBeUndefined();
    expect(child.$$typeof).toBeUndefined();
    expect(Object.hasOwn(child, '$$typeof')).toBe(false);
    expect(isValidElement(child)).toBe(false);
    expect(() => child.unprovidedProbeService).toThrow('cannot get property "unprovidedProbeService" without inject');
    await probe.dispose();
    for (const service of ['connection', 'typert', 'remote', 'configForms', 'settingsSchema', 'locale',
      'slots', 'sessions', 'workspaces', 'uiSession', 'uiWorkspace', 'uiConversation', 'inputTriggers', 'commandUi', 'fileUpload']) {
      expect(ctx.get(service), service).toBeDefined();
    }
    for (const plugin of [chat, trajectory, commands, permissions]) {
      const runtime = ctx.registry.get(plugin);
      expect(runtime, 'critical plugin is registered').toBeDefined();
      expect(runtime.fibers.length).toBeGreaterThan(0);
      for (const fiber of runtime.fibers) expect(fiber.state, fiber.name).toBe(2);
    }
    const fibers = [...ctx.registry.values()].flatMap(runtime => [...runtime.fibers]);
    // Chat optionally decorates the original right-sidebar tab list. The main
    // host supplies its own file panel and intentionally has no such provider.
    const requiredFibers = fibers.filter(fiber => !(Object.keys(fiber.inject).length === 1 && ('sidebarRightTabs' in fiber.inject || 'documentPreviews' in fiber.inject)));
    expect(requiredFibers.filter(fiber => fiber.state !== 2).map(fiber => [fiber.name, fiber.state])).toEqual([]);
    expect(ctx.commandUi).toBeInstanceOf(commands.CommandUiRuntime);
    const views = ctx.slots.entries('conversation.view').map(entry => entry.options.id);
    expect(views).toEqual(expect.arrayContaining(['chat', 'trajectory']));
    expect(ctx.slots.entries('settings.general.group.display.item').some(entry => entry.options.id === 'permission')).toBe(true);
    expect(ctx.slots.entries('conversation.input.permission')).toHaveLength(1);
    // Exercise the actual registered views, including delayed slot injection.
    const sourceRef = { object: { workspaceId: 'ws', scope: { kind: 'project', projectId: 7 }, kind: 'file', id: '9' }, revision: 'sha256:fixed', fileVersion: 1, title: 'sample.txt' };
    const fixedPath = `mind-source/${btoa(JSON.stringify(sourceRef)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')}/sample.txt`;
    const text = `Inspect@${fixedPath}\n<mind-file-source>${JSON.stringify({ sourceRef, content: 'private model bytes' })}</mind-file-source>`;
    const evaluated = ctx.uiConversation.userText.createEvaluator()({ text, facts: {} });
    expect(evaluated).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'mindSource', data: { path: fixedPath, label: 'sample.txt · v1' } }),
    ]));
    expect(ctx.slots.entries('conversation.user.text.node').some(entry => entry.options.key === 'mindSource')).toBe(true);
    expect(fixture.calls).toContain('api/settings/describe');
    expect(fixture.pending.size).toBeGreaterThan(0);
    expect(fixture.streams.size).toBeGreaterThan(0);
    const entryErrors: unknown[] = [];
    const unsubscribeErrors = ctx.slots.onEntryError((_slot, _entry, error) => entryErrors.push(error));
    const portal = document.createElement('div'); portal.className = 'dsh-ui-host'; document.body.append(portal);
    try {
      render(<HostPortalProvider value={portal}><div className="dsh-ui-host">{ctx.slots.renderSlot('root', { mode: 'chat' })}</div></HostPortalProvider>);
      await waitFor(() => {
        expect(entryErrors).toEqual([]);
        expect(document.querySelector('.dsh-ui-frame')).not.toBeNull();
      });
      expect(errors).not.toHaveBeenCalled();
    } finally { cleanup(); unsubscribeErrors(); portal.remove(); }
  } finally {
    await client.dispose();
    await client.dispose();
    expect(fixture.closed).toHaveBeenCalledOnce();
    expect(fixture.pending.size).toBe(0);
    expect(fixture.streams.size).toBe(0);
    errors.mockRestore();
    if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor);
    else Reflect.deleteProperty(document, 'fonts');
  }
});


it.each([false, true])('opens selected session blank=%s without starving timers and renders its original scope', async (blank) => {
  fixture.catalog = true; fixture.blank = blank; fixture.calls.length = 0; fixture.opens.length = 0; fixture.closed.mockClear();
  fixture.releaseFollow = undefined; fixture.measure.mockClear();
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  const client = await createDshClient(7);
  const portal = document.createElement('div'); portal.className = 'dsh-ui-host'; document.body.append(portal);
  const entryErrors: unknown[] = [];
  const unsubscribe = client.ctx.slots.onEntryError((_slot, _entry, error) => entryErrors.push(error));
  try {
    await waitFor(() => expect(client.ctx.sessions.list.getSnapshot().byId['fixture-session']).toBeDefined());
    render(<Profiler id="selected-session" onRender={() => {}}><HostPortalProvider value={portal}><div className="dsh-ui-host">{client.ctx.slots.renderSlot('root', { mode: 'chat' })}</div></HostPortalProvider></Profiler>);
    let selected = false;
    const selection = client.select('fixture-session').then(reference => { selected = true; return reference; });
    await waitFor(() => expect(fixture.releaseFollow).toBeDefined());
    expect(fixture.opens.find(item => item.endpoint === 'session/follow')?.payload).toEqual({ args: { request: {
      address: { kind: 'session', sessionId: 'fixture-session' }, assistantStream: true, activate: true,
      maxMessages: 500, turnWindow: { minMessages: 50, minTurns: 2 },
    } } });
    expect(selected).toBe(false);
    const binding = client.ctx.sessions.binding('fixture-session');
    expect(binding).toBeDefined();
    expect(binding.session.getSnapshot().openState).toBe('loading');
    expect(binding.session.getSnapshot().blank).toBe(blank);
    expect(binding.ctx.fiber.state).toBe(2);
    expect(isValidElement(binding.ctx)).toBe(false);
    expect(() => binding.ctx.unprovidedProbeService).toThrow('cannot get property "unprovidedProbeService" without inject');

    const timer = AbortSignal.timeout(10);
    await new Promise<void>(resolve => timer.addEventListener('abort', () => resolve(), { once: true }));
    expect(timer.aborted).toBe(true);
    expect(selected).toBe(false);
    expect(entryErrors).toEqual([]);
    fixture.releaseFollow!();
    const reference = await selection;
    cleanup();
    render(<HostPortalProvider value={portal}><div className="dsh-ui-host">{client.ctx.slots.renderSlot('root', { mode: 'chat', reference })}</div></HostPortalProvider>);
    expect(selected).toBe(true);
    expect(binding.session.getSnapshot().openState).toBe('open');
    expect(binding.session.getSnapshot().blank).toBe(blank);
    expect(client.ctx.sessions.scope('fixture-session')).toBe(binding.ctx);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    await waitFor(() => {
      expect(entryErrors).toEqual([]);
      expect(screen.getByRole('textbox')).toHaveAttribute('data-composer-input');
      if (!blank) expect(screen.getAllByRole('tab')).toHaveLength(2);
    });
    const input = client.ctx.conversation.input.for(binding.ctx);
    const beforeDraft = input.state.getSnapshot().draft;
    const composer = screen.getByRole('textbox');
    const beforeReferences = (composer.textContent ?? '').split('README.md').length - 1;
    await act(async () => { await client.insertFile('fixture-session', 'README.md'); });
    await waitFor(() => {
      expect(input.state.getSnapshot().draft).toBe(beforeDraft + '@README.md ');
      expect(screen.getByRole('textbox')).toBe(composer);
      expect((composer.textContent ?? '').split('README.md').length - 1).toBe(beforeReferences + 1);
      expect(client.ctx.conversation.input.for(binding.ctx)).toBe(input);
    });
    await act(async () => { await client.insertFile('fixture-session', 'SECOND.md'); });
    await waitFor(() => {
      expect(input.state.getSnapshot().draft).toBe(beforeDraft + '@README.md @SECOND.md ');
      expect(screen.getByRole('textbox')).toBe(composer);
      expect(composer).toHaveTextContent('README.md');
      expect(composer).toHaveTextContent('SECOND.md');
      const occurrences = input.state.getSnapshot().occurrences;
      expect(occurrences.slice(-2).map(occurrence => occurrence.label)).toEqual(['README.md', 'SECOND.md']);
    });
    if (Reflect.get(globalThis, '__dshProfilerTest')) {
      expect(fixture.measure.mock.calls.some(call => String(call[0]).startsWith('\u200b'))).toBe(true);
    }
    if (!blank) expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/Chat|对话|聊天/), expect.stringMatching(/Trajectory|轨迹/)]));
  } finally {
    cleanup(); unsubscribe(); portal.remove();
    const sessions = client.ctx.sessions;
    await client.dispose();
    expect(fixture.pending.size).toBe(0); expect(fixture.streams.size).toBe(0);
    expect(sessions.binding('fixture-session')).toBeUndefined();
    fixture.catalog = false; fixture.blank = false;
    if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor); else Reflect.deleteProperty(document, 'fonts');
  }
});


it('publishes initial busy and clears host busy after real status events update the catalog', async () => {
  fixture.catalog = true; fixture.blank = false;
  const client = await createDshClient(7);
  const listener = vi.fn();
  const lateListener = vi.fn();
  let unsubscribe = () => {};
  let unsubscribeLate = () => {};
  let unsubscribeCatalog = () => {};
  const synchronousBusy: boolean[] = [];
  try {
    await waitFor(() => expect(client.ctx.sessions.list.getSnapshot().byId['fixture-session']).toBeDefined());
    unsubscribe = client.subscribe(listener);
    expect(listener).toHaveBeenCalledWith('busy', false);
    let previousRunning = false;
    unsubscribeCatalog = client.ctx.sessions.list.subscribe(() => {
      const running = client.ctx.sessions.list.getSnapshot().byId['fixture-session'].running;
      if (running !== previousRunning && listener.mock.calls.some(call => call[0] === 'busy' && call[1] === running)) synchronousBusy.push(running);
      previousRunning = running;
    });
    fixture.emitEvent!({ type: 'emit', event: 'api-session/status', args: ['fixture-session', true] });
    await waitFor(() => {
      expect(client.ctx.sessions.list.getSnapshot().byId['fixture-session'].running).toBe(true);
      expect(listener).toHaveBeenCalledWith('busy', true);
    });
    unsubscribeLate = client.subscribe(lateListener);
    expect(lateListener).toHaveBeenCalledWith('busy', true);
    listener.mockClear(); lateListener.mockClear();
    fixture.emitEvent!({ type: 'emit', event: 'api-session/status', args: ['fixture-session', false] });
    await waitFor(() => {
      expect(client.ctx.sessions.list.getSnapshot().byId['fixture-session'].running).toBe(false);
      expect(listener).toHaveBeenCalledWith('busy', false);
      expect(lateListener).toHaveBeenCalledWith('busy', false);
      expect(listener).toHaveBeenCalledWith('filesChanged', undefined);
    });
    expect(listener.mock.calls.filter(call => call[0] === 'busy').at(-1)).toEqual(['busy', false]);
    expect(synchronousBusy).toEqual([]);
  } finally {
    unsubscribe(); unsubscribeLate(); unsubscribeCatalog(); await client.dispose();
    fixture.catalog = false;
    expect(fixture.pending.size).toBe(0); expect(fixture.streams.size).toBe(0);
  }
});


it.each([false, true])('reselects the same blank session after cancellation (wait for first rejection=%s)', async (waitForRejection) => {
  fixture.catalog = true; fixture.blank = true; fixture.releaseFollow = undefined;
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  const client = await createDshClient(7);
  const portal = document.createElement('div'); portal.className = 'dsh-ui-host'; document.body.append(portal);
  const entryErrors: unknown[] = [];
  const unsubscribe = client.ctx.slots.onEntryError((_slot, _entry, error) => entryErrors.push(error));
  try {
    await waitFor(() => expect(client.ctx.sessions.list.getSnapshot().byId['fixture-session']).toBeDefined());
    render(<Profiler id="cancelled-selection" onRender={() => {}}><HostPortalProvider value={portal}><div className="dsh-ui-host">{client.ctx.slots.renderSlot('root', { mode: 'chat' })}</div></HostPortalProvider></Profiler>);
    const controller = new AbortController();
    const first = client.select('fixture-session', controller.signal).then(() => ({ resolved: true }), error => ({ error }));
    await waitFor(() => expect(fixture.releaseFollow).toBeDefined());
    const reason = new DOMException('Selection effect cleanup', 'AbortError');
    controller.abort(reason);
    if (waitForRejection) {
      expect(await first).toEqual({ error: reason });
    }
    let secondResolved = false;
    const second = client.select('fixture-session').then(reference => { secondResolved = true; return reference; });
    await waitFor(() => expect(client.ctx.sessions.retainInfo('fixture-session').getSnapshot().retainedBy.mainView).toBe(1));
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(secondResolved).toBe(false);
    const sessions = client.ctx.sessions;
    const binding = sessions.binding('fixture-session');
    expect(binding).toBeDefined();
    expect(sessions.retainInfo('fixture-session').getSnapshot().retainedBy.mainView).toBe(1);
    fixture.releaseFollow!();
    const reference = await second;
    cleanup();
    render(<HostPortalProvider value={portal}>{client.ctx.slots.renderSlot('root', { mode: 'chat', reference })}</HostPortalProvider>);
    const firstResult = await first;
    expect(firstResult).toHaveProperty('error');
    expect(sessions.binding('fixture-session')).toBe(binding);
    expect(sessions.retainInfo('fixture-session').getSnapshot().retainedBy.mainView).toBe(1);
    expect(binding.session.getSnapshot().openState).toBe('open');
    await waitFor(() => {
      expect(entryErrors).toEqual([]);
      expect(screen.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
      expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-disabled', 'true');
    });
  } finally {
    cleanup(); unsubscribe(); portal.remove(); await client.dispose();
    fixture.catalog = false; fixture.blank = false;
    expect(fixture.pending.size).toBe(0); expect(fixture.streams.size).toBe(0);
    if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor); else Reflect.deleteProperty(document, 'fonts');
  }
});


it('keeps two original Session scopes independently rendered and explicitly routes references', async () => {
  fixture.catalog = true; fixture.dual = true; fixture.followReleases.clear();
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  const client = await createDshClient(7);
  try {
    const firstOpening = client.select('fixture-session');
    const secondOpening = client.select('second-session');
    await waitFor(() => expect(fixture.followReleases.size).toBe(2));
    fixture.followReleases.get('second-session')!();
    const second = await secondOpening;
    fixture.followReleases.get('fixture-session')!();
    const first = await firstOpening;
    expect(first.sessionId).toBe('fixture-session');
    expect(second.sessionId).toBe('second-session');
    render(<div>{client.ctx.slots.renderSlot('root', { mode: 'chat', reference: first })}
      {client.ctx.slots.renderSlot('root', { mode: 'chat', reference: second })}</div>);
    await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
    expect([...document.querySelectorAll('[data-conversation-session]')].map(node => node.getAttribute('data-conversation-session')))
      .toEqual(expect.arrayContaining(['fixture-session', 'second-session']));
    await act(async () => { await Promise.all([client.insertFile('fixture-session', 'first.md'), client.insertFile('second-session', 'second.md')]); });
    const drafts = screen.getAllByRole('textbox').map(node => node.textContent);
    expect(drafts.filter(value => value?.includes('first.md'))).toHaveLength(1);
    expect(drafts.filter(value => value?.includes('second.md'))).toHaveLength(1);
    expect(drafts.every(value => !(value?.includes('first.md') && value?.includes('second.md')))).toBe(true);
    cleanup(); first.release(); second.release();
    expect(fixture.calls.some(path => path.endsWith('/cancel'))).toBe(false);
    const reopened = await client.select('fixture-session');
    render(client.ctx.slots.renderSlot('root', { mode: 'chat', reference: reopened }));
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveTextContent('first.md'));
    cleanup();
    expect(reopened.sessionId).toBe('fixture-session');
    reopened.release();
  } finally { cleanup(); await client.dispose(); fixture.catalog = false; fixture.dual = false;
    if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor); else Reflect.deleteProperty(document, 'fonts');
  }
});

it('shows the host welcome only on request and preserves the blank session composer', async () => {
  fixture.modelsReady = true; fixture.catalog = true; fixture.blank = true; fixture.releaseFollow = undefined;
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  try {
    const props = { projectId: 7, sessionId: 'fixture-session' };
    const view = render(<DshConversationHost {...props} welcome={<h2>Welcome</h2>} />);
    await waitFor(() => expect(fixture.releaseFollow).toBeDefined());
    await act(async () => { fixture.releaseFollow!(); });
    const editor = await screen.findByRole('textbox', { name: '输入消息，@ 引用，/ 调用指令' });
    await act(async () => { await insertDshFileReference(7, 'fixture-session', 'note.md'); });
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Choose workspace|选择工作区/i })).toBeNull();
    view.rerender(<DshConversationHost {...props} />);
    expect(screen.queryByRole('heading', { name: 'Welcome' })).toBeNull();
    expect(screen.getByRole('button', { name: /Choose workspace|选择工作区/i })).toBeVisible();
    expect(screen.getByRole('textbox')).toBe(editor);
    expect(editor).toHaveTextContent('note.md');
    expect(editor).not.toHaveAccessibleName('输入消息，@ 引用，/ 调用指令');
  } finally {
    cleanup(); await disposeDshClients();
    fixture.modelsReady = false; fixture.catalog = false; fixture.blank = false;
    if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor); else Reflect.deleteProperty(document, 'fonts');
  }
});

it.each([7, null])('two actual Hosts scope composer and stop controls, keep hidden runs subscribed and restore the original draft for owner %s', async (projectId) => {
  // Earlier fixtures use the same synthetic IDs; isolate their persisted drafts.
  localStorage.removeItem('dsh.conversation.fixture-session');
  localStorage.removeItem('dsh.conversation.second-session');
  fixture.catalog = true; fixture.dual = true; fixture.blank = false; fixture.followReleases.clear(); fixture.rpcRequests = [];
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  const readyA = vi.fn(), readyB = vi.fn(), busy = vi.fn(), modelA = vi.fn(), modelB = vi.fn(), sessionRuns = vi.fn();
  window.addEventListener('mind:dsh-project-busy', busy);
  window.addEventListener('mind:dsh-session-runs', sessionRuns);
  const shell = (first = true) => <div>
    {first ? <DshConversationHost projectId={projectId} sessionId="fixture-session" focused={false} onReady={readyA} onModelChange={modelA} /> : null}
    <DshConversationHost projectId={projectId} sessionId="second-session" focused onReady={readyB} onModelChange={modelB} />
  </div>;
  const view = render(shell());
  try {
    await waitFor(() => expect(fixture.followReleases.size).toBe(2));
    await act(async () => { fixture.followReleases.get('second-session')!(); fixture.followReleases.get('fixture-session')!(); });
    await waitFor(() => { expect(readyA).toHaveBeenCalledOnce(); expect(readyB).toHaveBeenCalledOnce(); });
    expect(modelA).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'fixture-session', running: false }));
    expect(modelB).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'second-session', running: false }));
    await act(async () => { await insertDshFileReference(projectId, 'fixture-session', 'first.md'); });
    const hosts = [...document.querySelectorAll('[data-dsh-component-host]')] as HTMLElement[];
    expect(within(hosts[0]).getByRole('textbox')).toHaveTextContent('first.md');
    expect(within(hosts[1]).getByRole('textbox')).not.toHaveTextContent('first.md');
    await act(async () => {
      fixture.emitEvent!({ type: 'emit', event: 'api-session/status', args: ['fixture-session', true] });
    });
    await waitFor(() => expect(modelA).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'fixture-session', running: true })));
    expect(modelB).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'second-session', running: false }));
    await act(async () => { fixture.emitEvent!({ type: 'emit', event: 'api-session/status', args: ['second-session', true] }); });
    await waitFor(() => expect(modelB).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'second-session', running: true })));
    fireEvent.click(await within(hosts[1]).findByRole('button', { name: /Stop generating|停止生成/ }));
    await waitFor(() => expect(fixture.rpcRequests).toHaveLength(1));
    expect(fixture.rpcRequests[0].payload.args.request.sessionId).toBe('second-session');
    view.rerender(shell(false));
    expect(fixture.rpcRequests).toHaveLength(1);
    const secondInput = within(hosts[1]).getByRole('textbox');
    act(() => secondInput.focus());
    view.rerender(shell());
    await waitFor(() => expect(readyA).toHaveBeenCalledTimes(2));
    expect(document.activeElement).toBe(secondInput);
    view.unmount();
    busy.mockClear(); modelA.mockClear(); modelB.mockClear(); sessionRuns.mockClear();
    fixture.emitEvent!({ type: 'emit', event: 'api-session/status', args: ['fixture-session', false] });
    fixture.emitEvent!({ type: 'emit', event: 'api-session/status', args: ['second-session', false] });
    await waitFor(() => expect(busy.mock.calls.some(([event]) => event.detail.busy === false)).toBe(true));
    await waitFor(() => expect(sessionRuns).toHaveBeenCalledWith(expect.objectContaining({ detail: { projectId, runningBySession: { 'fixture-session': false, 'second-session': false } } })));
    expect(modelA).not.toHaveBeenCalled(); expect(modelB).not.toHaveBeenCalled();
    render(<DshConversationHost projectId={projectId} sessionId="fixture-session" />);
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveTextContent('first.md'));
  } finally {
    cleanup(); await disposeDshClients(); window.removeEventListener('mind:dsh-project-busy', busy); window.removeEventListener('mind:dsh-session-runs', sessionRuns);
    fixture.catalog = false; fixture.dual = false;
    if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor); else Reflect.deleteProperty(document, 'fonts');
  }
});

it('invalidates the Session catalog for title, create, delete and order changes without status churn or subscribe replay', async () => {
  fixture.catalog = true; fixture.dual = true;
  const client = await createDshClient(7);
  const changes = vi.fn();
  try {
    await waitFor(() => expect(client.ctx.sessions.list.getSnapshot().ids).toHaveLength(2));
    client.subscribe(type => { if (type === 'sessionsChanged') changes(); });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(changes).not.toHaveBeenCalled();
    const emit = async (event: string, args: unknown[]) => {
      fixture.emitEvent!({ type: 'emit', event, args });
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    await emit('api-session/status', ['fixture-session', true]);
    expect(changes).not.toHaveBeenCalled();
    const summary = { sessionId: 'fixture-session', updatedAt: 1, running: true, blank: false, agentAvailable: true, cwd: '/fixture/project' };
    await emit('api-session/added', [{ ...summary, projections: { kind: 'sequenced', asOfSeq: 1, values: { title: 'Automatic title' } } }]);
    await waitFor(() => expect(changes).toHaveBeenCalledTimes(1));
    // Replayed metadata does not invalidate a second time.
    await emit('api-session/added', [{ ...summary, projections: { kind: 'sequenced', asOfSeq: 1, values: { title: 'Automatic title' } } }]);
    expect(changes).toHaveBeenCalledTimes(1);
    await emit('api-session/added', [{ ...summary, sessionId: 'new-session', running: false, updatedAt: 2 }]);
    await waitFor(() => expect(changes).toHaveBeenCalledTimes(2));
    await emit('api-session/removed', ['new-session']);
    await waitFor(() => expect(changes).toHaveBeenCalledTimes(3));
    await emit('api-session/activity', ['second-session', 3]);
    await waitFor(() => expect(changes).toHaveBeenCalledTimes(4));
    // Several catalog writes in a turn publish one invalidation.
    client.ctx.sessions.handleSessionAdded({ ...summary, sessionId: 'batch-a', updatedAt: 4 });
    client.ctx.sessions.handleSessionAdded({ ...summary, sessionId: 'batch-b', updatedAt: 5 });
    await waitFor(() => expect(changes).toHaveBeenCalledTimes(5));
    const late = vi.fn();
    client.subscribe(type => { if (type === 'sessionsChanged') late(); });
    expect(late).not.toHaveBeenCalled();
    client.ctx.sessions.handleSessionRemoved('batch-a');
    await client.dispose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(changes).toHaveBeenCalledTimes(5);
  } finally { await client.dispose(); fixture.catalog = false; fixture.dual = false; }
});

it('invalidates the Session catalog for Workspace pins and archives without replay or runtime churn', async () => {
  fixture.catalog = true; fixture.dual = true;
  const client = await createDshClient(7);
  const listener = vi.fn();
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  try {
    await waitFor(() => expect(client.ctx.sessions.list.getSnapshot().ids).toHaveLength(2));
    // The service exposes the real model as its list; use its exported follow
    // sink boundary so the original graph and model notifications stay active.
    const model = client.ctx.workspaces.list as ClientWorkspaceModel;
    const sessions = client.ctx.sessions.list.getSnapshot();
    client.subscribe(listener);
    listener.mockClear();
    const baseline = { items: [], pinnedSessionIds: [], archivedSessionIds: [] };
    model.replaceBaseline(baseline);
    await settle();
    expect(listener).not.toHaveBeenCalled();

    model.replacePinned(['fixture-session', 'second-session']);
    await settle();
    expect(listener.mock.calls).toEqual([['sessionsChanged', undefined]]);
    listener.mockClear();
    model.replacePinned(['second-session', 'fixture-session']);
    await settle();
    expect(listener.mock.calls).toEqual([['sessionsChanged', undefined]]);
    listener.mockClear();
    model.replacePinned(['second-session']);
    model.replaceArchived(['fixture-session']);
    await settle();
    expect(listener.mock.calls).toEqual([['sessionsChanged', undefined]]);
    listener.mockClear();

    const pinned = { ...baseline, pinnedSessionIds: ['second-session'], archivedSessionIds: ['fixture-session'] };
    model.replaceBaseline(pinned);
    model.handleCarrierFailure();
    await settle();
    model.replaceBaseline(pinned);
    await settle();
    expect(listener).not.toHaveBeenCalled();

    model.replaceBaseline(baseline);
    await settle();
    expect(listener.mock.calls).toEqual([['sessionsChanged', undefined]]);
    expect(client.ctx.sessions.list.getSnapshot()).toBe(sessions);
    listener.mockClear();

    model.replacePinned(['fixture-session']);
    // Let the real model publish, then dispose before the adapter's queued work.
    await Promise.resolve();
    const disposing = client.dispose();
    listener.mockClear();
    await disposing;
    model.replaceArchived(['second-session']);
    await settle();
    expect(listener).not.toHaveBeenCalled();
  } finally { await client.dispose(); fixture.catalog = false; fixture.dual = false; }
});

it('publishes exact Session running facts from the original catalog and clears on disposal', async () => {
  fixture.catalog = true; fixture.dual = true;
  const client = await createDshClient(7); const listener = vi.fn();
  try {
    await waitFor(() => expect(client.ctx.sessions.list.getSnapshot().byId['second-session']).toBeDefined());
    client.subscribe(listener);
    expect(listener).toHaveBeenCalledWith('sessionRuns', { 'fixture-session': false, 'second-session': false });
    fixture.emitEvent!({ type: 'emit', event: 'api-session/status', args: ['fixture-session', true] });
    await waitFor(() => expect(listener).toHaveBeenCalledWith('sessionRuns', { 'fixture-session': true, 'second-session': false }));
    fixture.emitEvent!({ type: 'emit', event: 'api-session/status', args: ['fixture-session', false] });
    await waitFor(() => expect(listener.mock.calls.filter(call => call[0] === 'sessionRuns').at(-1)?.[1]).toEqual({ 'fixture-session': false, 'second-session': false }));
    await client.dispose();
    expect(listener.mock.calls.filter(call => call[0] === 'sessionRuns').at(-1)?.[1]).toEqual({});
  } finally { await client.dispose(); fixture.catalog = false; fixture.dual = false; }
});


it.each([[undefined, '新会话'], ['', '新会话'], [' \t\n', '新会话'], ['Saved title', 'Saved title']])('publishes authoritative Session titles for initial title=%j and automatic projections without runtime or subagent fallback leakage', async (title, initialTitle) => {
  fixture.catalog = true; fixture.dual = true; fixture.title = title;
  const client = await createDshClient(7);
  const listener = vi.fn();
  const titles = () => listener.mock.calls.filter(call => call[0] === 'sessionTitles');
  const emit = async (event: string, args: unknown[]) => {
    fixture.emitEvent!({ type: 'emit', event, args });
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  try {
    await waitFor(() => expect(client.ctx.sessions.list.getSnapshot().ids).toHaveLength(2));
    client.subscribe(listener);
    expect(titles()).toEqual([['sessionTitles', { 'fixture-session': initialTitle, 'second-session': '新会话' }]]);
    expect(listener.mock.calls.filter(call => call[0] === 'sessionsChanged')).toEqual([]);
    expect(client.ctx.sessions.binding('fixture-session')).toBeUndefined();
    await emit('api-session/status', ['fixture-session', true]);
    expect(titles()).toHaveLength(1);
    const summary = { sessionId: 'fixture-session', updatedAt: 1, running: true, blank: false, agentAvailable: true, cwd: '/fixture/project' };
    const automatic = { ...summary, projections: { kind: 'sequenced', asOfSeq: 1, values: { title: '  Automatic title  ', subagentCatalog: [{ id: 'child-session', label: 'Private child label' }] } } };
    await emit('api-session/added', [automatic]);
    await waitFor(() => expect(titles().at(-1)).toEqual(['sessionTitles', { 'fixture-session': '  Automatic title  ', 'second-session': '新会话' }]));
    expect(client.ctx.sessions.list.getSnapshot().byId['child-session']).toMatchObject({ displayTitle: 'Private child label' });
    expect(client.ctx.sessions.list.getSnapshot().ids).not.toContain('child-session');
    const late = vi.fn();
    const unsubscribe = client.subscribe(late);
    expect(late).toHaveBeenCalledWith('sessionTitles', { 'fixture-session': '  Automatic title  ', 'second-session': '新会话' });
    expect(late.mock.calls.filter(call => call[0] === 'sessionsChanged')).toEqual([]);
    unsubscribe();
    expect(titles()).toHaveLength(2);
    await emit('api-session/added', [automatic]);
    await emit('api-session/status', ['fixture-session', false]);
    expect(titles()).toHaveLength(2);
    await emit('api-session/removed', ['second-session']);
    await waitFor(() => expect(titles().at(-1)).toEqual(['sessionTitles', { 'fixture-session': '  Automatic title  ' }]));
    // A pending catalog publication cannot leak after this graph is disposed.
    client.ctx.sessions.handleSessionRemoved('fixture-session');
    const disposing = client.dispose();
    expect(titles().at(-1)).toEqual(['sessionTitles', {}]);
    listener.mockClear();
    await disposing;
    client.subscribe(listener);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(listener).not.toHaveBeenCalled();
  } finally { await client.dispose(); fixture.catalog = false; fixture.dual = false; fixture.title = undefined; }
});

it('bridges authoritative Session titles into the native cache across unmounted seats and clears disposed Workspace generations', async () => {
  const { useDshSessionTitles, setDshWorkspaceRoot } = await import('../../src/lib/dsh-host-events');
  fixture.catalog = true;
  setDshWorkspaceRoot('/fixture');
  const events = vi.fn();
  window.addEventListener('mind:dsh-session-titles', events);
  const emit = async (publish: (frame: unknown) => void, title: string, seq: number) => {
    await act(async () => {
      publish({ type: 'emit', event: 'api-session/added', args: [{
        sessionId: 'fixture-session', updatedAt: 1, running: false, blank: false, agentAvailable: true, cwd: '/fixture/project',
        projections: { kind: 'sequenced', asOfSeq: seq, values: { title } },
      }] });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  };
  try {
    const view = render(<DshConversationHost projectId={7} sessionId="fixture-session" />);
    await waitFor(() => expect(useDshSessionTitles.getState().byProject[7]).toEqual({ 'fixture-session': '新会话' }));
    const stalePublish = fixture.emitEvent!;
    view.unmount();
    await emit(stalePublish, 'Background automatic title', 1);
    await waitFor(() => expect(useDshSessionTitles.getState().byProject[7]).toEqual({ 'fixture-session': 'Background automatic title' }));
    expect(events.mock.calls.at(-1)?.[0].detail).toEqual({ projectId: 7, titlesBySession: { 'fixture-session': 'Background automatic title' } });
    await disposeDshClients();
    expect(useDshSessionTitles.getState().byProject[7]).toEqual({});
    events.mockClear();
    await emit(stalePublish, 'Disposed title', 2);
    expect(events).not.toHaveBeenCalled();
    expect(useDshSessionTitles.getState().byProject[7]).toEqual({});

    const reopened = render(<DshConversationHost projectId={7} sessionId="fixture-session" />);
    await waitFor(() => expect(useDshSessionTitles.getState().byProject[7]).toEqual({ 'fixture-session': '新会话' }));
    const currentPublish = fixture.emitEvent!;
    reopened.unmount();
    await emit(currentPublish, 'Current automatic title', 1);
    await waitFor(() => expect(useDshSessionTitles.getState().byProject[7]).toEqual({ 'fixture-session': 'Current automatic title' }));
    events.mockClear();
    await emit(stalePublish, 'Stale instance title', 3);
    expect(events).not.toHaveBeenCalled();
    expect(useDshSessionTitles.getState().byProject[7]).toEqual({ 'fixture-session': 'Current automatic title' });
    setDshWorkspaceRoot('/next-workspace');
    expect(useDshSessionTitles.getState()).toMatchObject({ workspaceRoot: '/next-workspace', byProject: {} });
    await disposeDshClients();
    events.mockClear();
    await emit(currentPublish, 'Old Workspace title', 2);
    expect(events).not.toHaveBeenCalled();
    expect(useDshSessionTitles.getState().byProject).toEqual({});
  } finally {
    cleanup(); await disposeDshClients(); setDshWorkspaceRoot(null);
    window.removeEventListener('mind:dsh-session-titles', events);
    fixture.catalog = false;
  }
});


it('keeps a newly created blank Session composer interactive after the shared Workspace stream updates ownership', async () => {
  const { installContextStreams } = await import('../dsh-assistant/scripts/context-streams.mjs');
  fixture.catalog = true; fixture.blank = true; fixture.releaseFollow = undefined;
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  const context = { kind: 'project', id: 7, name: 'Native Project', directory: '/fixture/project', workspaceId: 'native-project' };
  const workspace = { workspaceId: 'native-project', title: 'Native Project', path: context.directory,
    sessionIds: ['old-session'], createdAt: '2026-10-25T00:00:00Z', updatedAt: '2026-10-25T00:00:00Z' };
  let baseline = { items: [workspace], pinnedSessionIds: [], archivedSessionIds: [] };
  const frames: unknown[] = [{ type: 'baseline', value: baseline }];
  let wake: (() => void) | undefined;
  const gateway = { async *openWireStream(_endpoint: string, _payload: unknown, _uplink: unknown, _peer: unknown, signal: AbortSignal) {
    const abort = () => wake?.(); signal.addEventListener('abort', abort);
    try {
      while (!signal.aborted) {
        if (!frames.length) await new Promise<void>(resolve => { wake = resolve; if (signal.aborted) resolve(); });
        wake = undefined;
        if (!signal.aborted && frames.length) yield frames.shift();
      }
    } finally { signal.removeEventListener('abort', abort); }
  }, dispatchRpc() {} };
  installContextStreams({ typertGateway: gateway }, {
    workspace: context, select: () => context, snapshot: async () => baseline,
  });
  fixture.workspaceOpen = signal => gateway.openWireStream('workspace/follow', { args: {}, mindContext: context }, undefined, undefined, signal);
  const client = await createDshClient(7);
  const portal = document.createElement('div'); portal.className = 'dsh-ui-host'; document.body.append(portal);
  try {
    await waitFor(() => expect(client.ctx.workspaces.list.getSnapshot().phase).toBe('ready'));
    const selection = client.select('fixture-session');
    await waitFor(() => expect(fixture.releaseFollow).toBeDefined());
    fixture.releaseFollow!();
    const reference = await selection;
    render(<HostPortalProvider value={portal}><div className="dsh-ui-host">{client.ctx.slots.renderSlot('root', { mode: 'chat', reference })}</div></HostPortalProvider>);
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveAttribute('aria-label', 'Choose workspace'));
    await act(async () => {
      baseline = { ...baseline, items: [{ ...workspace, sessionIds: ['old-session', 'fixture-session'], updatedAt: '2026-10-25T00:01:00Z' }] };
      frames.push({ type: 'upsert', workspace: baseline.items[0] });
      wake?.();
    });
    await waitFor(() => {
      expect(client.ctx.workspaces.list.getSnapshot().items[0].sessionIds).toContain('fixture-session');
      expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-label', 'Choose workspace');
      expect(screen.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
    });
  } finally {
    cleanup(); await client.dispose(); portal.remove(); fixture.workspaceOpen = undefined; fixture.catalog = false; fixture.blank = false;
    if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor); else Reflect.deleteProperty(document, 'fonts');
  }
});


it('bounds idle retained Session generations to four and reloads an evicted generation from history', async () => {
  fixture.catalog = true; fixture.calls.length = 0;
  fixture.sessionIds = Array.from({ length: 7 }, (_, index) => `idle-${index}`);
  fixture.followReleases.clear();
  const client = await createDshClient(7);
  const visit = async (id: string) => {
    const opening = client.select(id);
    await waitFor(() => expect(fixture.followReleases.has(id)).toBe(true));
    fixture.followReleases.get(id)!();
    const selected = await opening;
    selected.release();
  };
  try {
    for (const id of fixture.sessionIds) await visit(id);
    await waitFor(() => expect(fixture.sessionIds!.filter(id => client.ctx.sessions.binding(id))).toHaveLength(4));
    expect(client.ctx.sessions.binding('idle-0')).toBeUndefined();
    expect(client.ctx.sessions.binding('idle-6')).toBeDefined();
    const before = fixture.opens.filter(open => open.endpoint === 'session/follow' && (open.payload as any).args.request.address.sessionId === 'idle-0').length;
    fixture.followReleases.delete('idle-0');
    await visit('idle-0');
    expect(fixture.opens.filter(open => open.endpoint === 'session/follow' && (open.payload as any).args.request.address.sessionId === 'idle-0')).toHaveLength(before + 1);
    expect(fixture.calls.some(path => path.endsWith('/cancel'))).toBe(false);
  } finally { await client.dispose(); fixture.catalog = false; fixture.sessionIds = undefined; }
});

it.each(['request', 'stream', 'interaction', 'submission', 'running', 'mainView', 'attachment', 'draft'])(
  'never unloads a Session protected by %s while applying the idle LRU budget', async kind => {
    fixture.catalog = true; fixture.calls.length = 0;
    fixture.sessionIds = ['protected', ...Array.from({ length: 6 }, (_, index) => `candidate-${index}`)];
    fixture.followReleases.clear();
    const client = await createDshClient(7);
    const cleanups: (() => void)[] = [];
    const visit = async (id: string) => {
      const opening = client.select(id);
      await waitFor(() => expect(fixture.followReleases.has(id)).toBe(true));
      fixture.followReleases.get(id)!();
      return opening;
    };
    try {
      const selected = await visit('protected');
      const binding = selected.binding;
      const controller = new AbortController(); cleanups.push(() => controller.abort());
      if (kind === 'request') {
        void client.ctx.connection.rpc.call('/api', 'fixture/pending', { args: { agentId: 'protected' } }, controller.signal).catch(() => {});
      } else if (kind === 'stream') {
        const stream = client.ctx.connection.rpc.open!('/api', 'fixture/stream', { args: { agentId: 'protected' } }, controller.signal)[Symbol.asyncIterator]();
        void stream.next();
      } else if (kind === 'interaction') {
        const publish = client.ctx.uiSession.registerPendingInteraction(() => 1);
        cleanups.push(publish({ key: 'pending-test', sessionId: 'protected' }, async () => {}));
      } else if (kind === 'submission') {
        const submission = binding.session.beginSubmission({ text: 'not yet durable', mode: 'queue', attachments: [] });
        const accepted = await binding.session.prompt([{ type: 'text', text: 'not yet durable' }], 'queue', undefined, submission.requestId);
        expect(accepted.ok).toBe(true);
        expect(binding.session.getSnapshot().pendingSubmissions).toHaveLength(1);
        cleanups.push(() => submission.abandon());
      } else if (kind === 'running') {
        client.ctx.sessions.handleSessionStatus('protected', true, true);
        cleanups.push(() => client.ctx.sessions.handleSessionStatus('protected', false, true));
      } else if (kind === 'mainView') {
        const reference = client.ctx.sessions.retain('protected', { source: 'mainView' });
        cleanups.push(() => reference.release());
      } else {
        const input = client.ctx.conversation.input.for(binding.ctx);
        if (kind === 'attachment') input.state.update(draft => { draft.attachmentIds = ['not-yet-durable' as any]; });
        else input.state.update(draft => { draft.draft = 'unpersisted text'; });
        cleanups.push(() => input.state.update(draft => { draft.attachmentIds = []; draft.draft = ''; }));
      }
      selected.release();
      for (const id of fixture.sessionIds.slice(1)) (await visit(id)).release();
      await waitFor(() => expect(fixture.sessionIds!.filter(id => client.ctx.sessions.binding(id))).toHaveLength(5));
      expect(client.ctx.sessions.binding('protected')).toBe(binding);
      expect(client.isIdle()).toBe(false);
      for (const cleanup of cleanups.splice(0)) cleanup();
      await waitFor(() => expect(fixture.sessionIds!.filter(id => client.ctx.sessions.binding(id))).toHaveLength(4));
      expect(client.ctx.sessions.binding('protected')).toBeUndefined();
    } finally {
      for (const cleanup of cleanups) cleanup();
      await client.dispose(); fixture.catalog = false; fixture.sessionIds = undefined;
    }
  },
);

it('expires an idle Session after five minutes and restores its exact persisted draft on re-entry', async () => {
  fixture.catalog = true; fixture.sessionIds = ['restore-id']; fixture.followReleases.clear();
  const client = await createDshClient(7);
  const residency = vi.fn();
  const unsubscribe = client.subscribe((type: string) => { if (type === 'residency') residency(); });
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  const clock = vi.spyOn(Date, 'now');
  const open = async () => {
    fixture.followReleases.delete('restore-id');
    const opening = client.select('restore-id');
    await waitFor(() => expect(fixture.followReleases.has('restore-id')).toBe(true));
    fixture.followReleases.get('restore-id')!();
    return opening;
  };
  try {
    const selected = await open();
    const text = 'survives idle eviction';
    client.ctx.conversation.input.for(selected.binding.ctx).state.update(draft => { draft.draft = text; });
    localStorage.setItem('dsh.conversation.restore-id', JSON.stringify({ draft: text, view: null, viewRequest: null }));
    residency.mockClear();
    selected.release();
    await waitFor(() => expect(residency).toHaveBeenCalled());
    expect(client.ctx.sessions.binding('restore-id')).toBeDefined();
    clock.mockReturnValue(Date.now() + 300_001);
    const pulse = client.ctx.sessions.retain('restore-id', { source: 'mainView' }); pulse.release();
    await waitFor(() => expect(client.ctx.sessions.binding('restore-id')).toBeUndefined());
    const reopened = await open();
    render(client.ctx.slots.renderSlot('root', { mode: 'chat', reference: reopened }));
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveTextContent(text));
    cleanup(); reopened.release();
  } finally {
    clock.mockRestore(); unsubscribe(); cleanup(); await client.dispose();
    fixture.catalog = false; fixture.sessionIds = undefined; localStorage.removeItem('dsh.conversation.restore-id');
    if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor); else Reflect.deleteProperty(document, 'fonts');
  }
});
