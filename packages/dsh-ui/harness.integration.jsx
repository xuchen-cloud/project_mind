import { expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { render, cleanup, screen, act, waitFor, fireEvent } from '@testing-library/react';
import { launch } from '../dsh-assistant/test/fixtures/launch-runtime.mjs';
import { startLocalProvider } from '../dsh-assistant/test/fixtures/local-provider.mjs';
import { createDshClient } from './adapters/client.jsx';
import { DshSurface } from './adapters/surface.jsx';

const carrier = vi.hoisted(() => ({}));
// Replace only the physical Tauri hop. The embedded client's own schemas, mux,
// Cordis graph and React views must accept the production Harness responses.
vi.mock('./adapters/transport.mjs', async () => {
  const { createWebConnectionRpc } = await import('./upstream/client/connection/src/client/rpc');
  const { RemoteStreamMuxClient } = await import('./upstream/api/gateway/src/client/stream-client');
  return { createTauriTransport() {
    const { origin, headers } = carrier.host;
    const Socket = createRequire(path.resolve('packages/dsh-assistant/package.json'))('ws');
    const mux = new RemoteStreamMuxClient(() => new Socket(origin.replace('http:', 'ws:') + '/api/remote.mux', { headers }));
    const send = (url, init) => fetch(new URL(url, origin), { ...init, headers: { ...init.headers, ...headers } });
    mux.start();
    return { rpc: createWebConnectionRpc(send, (...args) => mux.open(...args)), fetch: send, close: () => mux.close() };
  } };
});

it('renders a real scoped Session, model, plugin inventory and streamed answer', async () => {
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve() }) });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'mind-ui-harness-')));
  const project = { id: 7, name: 'UI integration', directory: path.join(dir, 'project') };
  const provider = await startLocalProvider();
  let client, reference;
  try {
    await mkdir(project.directory);
    carrier.host = await launch(path.join(dir, 'data'), undefined, {
      name: 'Local', modelId: 'local-test-model', baseUrl: provider.url, apiKey: 'local-integration-key', supportsImage: false,
    }, project);
    const { sessionId } = await carrier.host.rpc('session/create', {});
    client = await createDshClient(project.id);
    const { ctx } = client;
    reference = await client.select(sessionId);
    const errors = [];
    ctx.slots.onEntryError((slot, entry, error) => errors.push([slot, error.message]));
    const inventory = await ctx.remote.pluginInventory.list();
    expect(inventory.ok).toBe(true);
    expect(inventory.value.entries.length).toBeGreaterThan(0);
    expect((await ctx.remote.pluginManager.listBundles({})).ok).toBe(true);
    expect((await ctx.remote.pluginManager.listPlugins()).ok).toBe(true);
    const catalog = await ctx.remote.models.catalog();
    expect(catalog.ok).toBe(true);
    expect(catalog.value.groups.flatMap(group => group.models.map(model => model.id))).toContain('local-test-model');
    const host = mode => <DshSurface value={document.body}><div className="dsh-ui-host">
      {ctx.slots.renderSlot('root', { mode, reference })}
    </div></DshSurface>;
    const files = [];
    client.subscribe((event, file) => { if (event === 'file') files.push(file); });
    const sourceRef = { title: 'fixed.md', fileVersion: 2, revision: 'sha256:fixed' };
    const pathToken = Buffer.from(JSON.stringify(sourceRef)).toString('base64url');
    const text = `Check @other.txt @mind-source/${pathToken}/fixed.md\n<mind-file-source>{"content":"fixed bytes"}</mind-file-source>`;
    const view = render(host('chat'));
    expect(await screen.findByRole('textbox')).toHaveAttribute('data-composer-input');
    await act(async () => {
      const { session } = ctx.sessions.binding(sessionId);
      const sent = await session.prompt([{ type: 'text', text }], 'queue');
      expect(sent.ok).toBe(true);
    });
    await screen.findByText(/Local test provider reply/, {}, { timeout: 10000 });
    fireEvent.click(await screen.findByRole('button', { name: 'fixed.md · v2' }));
    fireEvent.click(screen.getByRole('button', { name: 'other.txt' }));
    expect(files).toEqual([{ path: 'fixed.md', sourceRef, sessionId }, { path: 'other.txt', sessionId }]);
    expect(view.container.textContent).not.toContain('fixed bytes');
    view.rerender(host('settings'));
    await waitFor(() => expect(view.container.querySelector('.dsh-ui-settings button')).toBeInTheDocument());
    view.rerender(host('plugins'));
    await waitFor(() => expect(view.container.querySelector('[data-plugin-panel][aria-busy="false"] [data-plugin-group="extensions"]')).toBeInTheDocument());
    // An official UI plugin must contribute its own interactive page, not just metadata.
    const card = view.container.querySelector('[data-plugin-item="agent-loop"] button');
    expect(card).toBeInTheDocument();
    fireEvent.click(card);
    await waitFor(() => expect(view.container.querySelector(
      '[data-plugin-item-detail="agent-loop"] [data-plugin-config] [data-slot="plugins.item"]',
    )).toBeInTheDocument());
    expect(errors).toEqual([]);
  } finally {
    cleanup();
    Reflect.deleteProperty(document, 'fonts');
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    reference?.release();
    await client?.dispose();
    await carrier.host?.stop();
    await provider.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
