// Run from the repository root with node packages/dsh-ui/composer-layout.browser.mjs.
// Use the local Harness so the permission selector participates in width measurements.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import { launch } from '../dsh-assistant/test/fixtures/launch-runtime.mjs';
import { startLocalProvider } from '../dsh-assistant/test/fixtures/local-provider.mjs';

const Socket = createRequire(new URL('../dsh-assistant/package.json', import.meta.url))('ws');
const playwright = process.env.OFFICE_PLAYWRIGHT_MODULE ?? 'packages/office-xlsx/node_modules/@playwright/test/index.mjs';
const { chromium, webkit } = await import(pathToFileURL(resolve(playwright)));
const output = resolve('output/playwright/composer-layout');
await mkdir(output, { recursive: true });
await writeFile(join(output, 'index.html'), '<!doctype html><html lang="zh-CN" class="mind-modern"><div id="root"></div><script type="module" src="./fixture.tsx"></script></html>');
await writeFile(join(output, 'fixture.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import '/src/styles/app.css';
import '/src/components/agent/conversation.css';
import '/src/components/agent/dsh-assistant.css';
import { ConversationWelcome } from '/src/components/agent/ConversationWelcome';
import { DshConversationHost } from '@project-mind/dsh-ui/adapters';
const sessionId = new URLSearchParams(location.search).get('session');
createRoot(document.getElementById('root')).render(
  <div className="workspace-right-sidebar" data-panel="conversation" style={{height:'100vh', width:346}}>
    <DshConversationHost projectId={7} sessionId={sessionId} welcome={<ConversationWelcome />} />
  </div>
);
`);

// Only replace Tauri's physical carrier. Keep authenticated traffic inside this test page.
await writeFile(join(output, 'transport.mjs'), `
import { createWebConnectionRpc } from '/packages/dsh-ui/upstream/client/connection/src/client/rpc';
import { RemoteStreamMuxClient } from '/packages/dsh-ui/upstream/api/gateway/src/client/stream-client';
export function createTauriTransport() {
  const mux = new RemoteStreamMuxClient(() => new WebSocket('ws://' + location.host + '/api/remote.mux'));
  mux.start();
  const send = (url, init) => fetch(new URL(url, location.origin), init);
  return { fetch: send, rpc: createWebConnectionRpc(send, (...args) => mux.open(...args)), close: () => mux.close() };
}
`);

async function verify(engine, origin, host, sessionId) {
  const browser = await engine.launch({ headless: true });
  try {
    const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce' });
    await page.route(origin + '/api/**', async route => {
      const request = route.request();
      const response = await fetch(new URL(new URL(request.url()).pathname, host.origin), {
        method: request.method(), headers: { ...host.headers, 'content-type': 'application/json' }, body: request.postDataBuffer(),
      });
      await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
    });
    await page.routeWebSocket('**/api/remote.mux', client => {
      const socket = new Socket(host.origin.replace('http:', 'ws:') + '/api/remote.mux', { headers: host.headers });
      const queue = [];
      client.onMessage(frame => socket.readyState === Socket.OPEN ? socket.send(frame) : queue.push(frame));
      socket.on('open', () => { for (const frame of queue) socket.send(frame); });
      socket.on('message', (frame, binary) => client.send(binary ? frame : frame.toString()));
      client.onClose(() => socket.close());
    });
    await page.goto(origin + '/output/playwright/composer-layout/index.html?session=' + encodeURIComponent(sessionId));
    await page.getByRole('button', { name: /访问模式/ }).waitFor();
    const model = page.locator('.mind-model-trigger').filter({ hasText: 'local-test-model' });
    await model.waitFor();
    const rail = page.locator('.workspace-right-sidebar');
    for (const width of [346, 280, 560]) {
      await rail.evaluate((element, width) => { element.style.width = width + 'px'; }, width);
      await rail.screenshot({ path: join(output, engine.name() + '-' + width + '.png') });
      const controls = await page.locator('[data-composer-card]').evaluate(card => {
        const box = card.getBoundingClientRect();
        return [...card.querySelectorAll('button')].filter(button => button.offsetWidth).map(button => {
          const rect = button.getBoundingClientRect();
          return { center: rect.top + rect.height / 2, left: rect.left - box.left, right: rect.right - box.left, fits: rect.right <= box.right };
        });
      });
      const context = engine.name() + ' ' + width + 'px ' + JSON.stringify(controls);
      assert.equal(controls.length, 4, context);
      for (const [i, item] of controls.entries()) {
        assert.ok(item.fits && item.left >= (controls[i - 1]?.right ?? 0), context);
        assert.ok(Math.abs(item.center - controls[0].center) < 1, context);
      }
      await model.click();
      await page.locator('.mind-model-menu').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.mind-model-menu').waitFor({ state: 'hidden' });
    }
    console.log(engine.name(), 'composer layout passed');
  } finally { await browser.close(); }
}

const dir = await realpath(await mkdtemp(join(tmpdir(), 'mind-composer-')));
const provider = await startLocalProvider();
let host, server;
try {
  const project = { id: 7, name: 'Layout', directory: join(dir, 'project') };
  await mkdir(project.directory);
  host = await launch(join(dir, 'data'), undefined, {
    name: 'Local', modelId: 'local-test-model', baseUrl: provider.url, apiKey: 'local-integration-key', supportsImage: false,
  }, project);
  const { sessionId } = await host.rpc('session/create', {});
  server = await createServer({
    server: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
    plugins: [{
      name: 'composer-layout-test', enforce: 'pre',
      resolveId(source, importer) {
        if (source === './transport.mjs' && importer?.endsWith('/packages/dsh-ui/adapters/client.jsx')) return join(output, 'transport.mjs');
      },
    }],
  });
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  for (const engine of [chromium, webkit]) await verify(engine, origin, host, sessionId);
} finally {
  await server?.close();
  await host?.stop();
  await provider.close();
  await rm(dir, { recursive: true, force: true });
}
