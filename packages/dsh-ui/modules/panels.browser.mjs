/** Real Host + production client/parent UI + Chromium sandbox iframe.
 * Run: PATH=$PWD/packages/agent-host/runtime/darwin-arm64:$PATH node packages/dsh-ui/modules/panels.browser.mjs
 * PLAYWRIGHT_MODULE may point to an installed playwright ESM entry. No downloads.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build, preview } from "vite";
import react from "@vitejs/plugin-react";
import { dshUiPlugin } from "../vite-aliases.mjs";
import {
  launch,
  waitFor,
} from "../../dsh-assistant/test/fixtures/launch-runtime.mjs";
import { startLocalProvider } from "../../dsh-assistant/test/fixtures/local-provider.mjs";
const root = fileURLToPath(new URL("../../../", import.meta.url));
async function playwright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    path.join(root, "packages/office-xlsx/node_modules/playwright/index.mjs"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate);
    } catch {
      continue;
    }
    return import(pathToFileURL(candidate).href);
  }
  throw new Error("Set PLAYWRIGHT_MODULE to an installed playwright/index.mjs");
}
const dir = await mkdtemp(path.join(tmpdir(), "mind-panels-browser-"));
const bodies = [];
const provider = await startLocalProvider({
  onSyntheticRequest: (body) => bodies.push(body),
});
const project = {
  id: 7,
  name: "Browser panels",
  directory: path.join(dir, "project"),
};
let host, server, browser;
const rpc = async (method, args) => {
  const response = await fetch(`${host.origin}/api/${method}`, {
    method: "POST",
    headers: { ...host.headers, "content-type": "application/json" },
    body: JSON.stringify({
      type: "client-request",
      rpcId: "panel-browser",
      method,
      payload: { args },
    }),
  });
  const envelope = await response.json();
  assert.equal(envelope.result.ok, true, JSON.stringify(envelope.result));
  return envelope.result.value;
};
try {
  await mkdir(project.directory);
  host = await launch(
    path.join(dir, "data"),
    undefined,
    {
      name: "Local",
      modelId: "local-test-model",
      baseUrl: provider.url,
      apiKey: "local-integration-key",
      supportsImage: false,
    },
    project,
  );
  const installed = await rpc("pluginManager/installBundle", {
    spec: fileURLToPath(new URL("./sample-table", import.meta.url)),
    options: { enabled: true },
  });
  assert.equal(installed.application, "applied");
  const genericId = "mind-browser-native-config";
  const generic = path.join(dir, "native-config");
  await mkdir(generic);
  await writeFile(
    path.join(generic, "package.json"),
    JSON.stringify({
      name: genericId,
      version: "1.0.0",
      type: "module",
      exports: {
        ".": "./host.mjs",
        "./client": "./client.js",
        "./cordis.patch.yml": "./cordis.patch.yml",
      },
      dsh: {
        bundle: { patch: "./cordis.patch.yml" },
        client: {
          platform: "web",
          inject: [
            "@deepseek-ai/dsh-client-ui-renderer",
            "@deepseek-ai/dsh-client-ui-react",
          ],
        },
      },
      engines: { dsh: "0.3.0-rc.4" },
    }),
  );
  await writeFile(path.join(generic, "host.mjs"), "export function apply() {}");
  await writeFile(
    path.join(generic, "cordis.patch.yml"),
    "- insert:\n    - id: native-config\n      name: " + genericId + "\n",
  );
  await writeFile(
    path.join(generic, "client.js"),
    `window.__ModuleLoader__.load({id:${JSON.stringify(genericId)},factory(require){const React=require('react');return {inject:['slots'],apply(ctx){ctx.slots.register({name:'plugins.bundle.config',key:${JSON.stringify(genericId)}},({view})=>React.createElement('button',{onClick:event=>{event.currentTarget.textContent='Native clicked '+view}},'Native config '+view));}};}});`,
  );
  assert.equal(
    (
      await rpc("pluginManager/installBundle", {
        spec: generic,
        options: { enabled: true },
      })
    ).application,
    "applied",
  );

  const { sessionId } = await host.rpc("session/create", {});
  const callId = crypto.randomUUID();
  provider.enqueueResponse({
    chunks: [""],
    toolCalls: [
      {
        index: 0,
        id: callId,
        type: "function",
        function: { name: "mind_table", arguments: "{}" },
      },
    ],
  });
  await host.rpc("session/prompt", {
    sessionId,
    requestId: crypto.randomUUID(),
    mode: "queue",
    content: [{ type: "text", text: "Run the synthetic table tool." }],
  });
  await waitFor(
    () =>
      bodies
        .flatMap((body) => body.messages)
        .some(
          (message) =>
            message.role === "tool" && message.tool_call_id === callId,
        ),
    "real mind_table result",
  );
  const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {createDshClient} from '/packages/dsh-ui/adapters/client.jsx';
import {DshSurface} from '/packages/dsh-ui/adapters/surface.jsx';
import '/packages/dsh-ui/styles/scoped.css';
import '/packages/dsh-ui/adapters/host.css';
const client = await createDshClient(7);
const root = createRoot(document.getElementById('root'));
let reference;
window.openSession = async id => {
  const previous = reference;
  reference = await client.select(id);
  root.render(React.createElement(DshSurface,{value:document.body},React.createElement('div',{className:'dsh-ui-host'},client.ctx.slots.renderSlot('root',{mode:'chat',reference}))));
  previous?.release();
};
await window.openSession(${JSON.stringify(sessionId)});
`;
  const transport = `
import {createWebConnectionRpc} from '/packages/dsh-ui/upstream/client/connection/src/client/rpc.ts';
import {RemoteStreamMuxClient} from '/packages/dsh-ui/upstream/api/gateway/src/client/stream-client.ts';
export function createTauriTransport(){const mux=new RemoteStreamMuxClient(()=>new WebSocket(location.origin.replace('http:','ws:')+'/api/remote.mux'));mux.start();const send=(url,init)=>fetch(new URL(url,location.origin),init);return {rpc:createWebConnectionRpc(send,(...args)=>mux.open(...args)),fetch:send,close:()=>mux.close()};}
`;
  const fixturePlugin = {
    name: "mind-panel-browser-fixture",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "/panel-fixture.jsx") return "\0panel-fixture.jsx";
      if (
        source === "./transport.mjs" &&
        importer?.endsWith("/adapters/client.jsx")
      )
        return "\0panel-test-transport.mjs";
    },
    async load(id) {
      if (id === "\0panel-fixture.jsx") return fixture;
      if (id === "\0panel-test-transport.mjs") return transport;
    },
  };
  // Serve a production bundle so dependency discovery cannot invalidate a
  // running session, and exercise the lazy frame in the release build.
  const outDir = path.join(dir, "dist");
  await build({
    root,
    configFile: false,
    logLevel: "error",
    plugins: [fixturePlugin, dshUiPlugin(), react()],
    resolve: { dedupe: ["react", "react-dom"] },
    build: {
      outDir,
      target: "es2022",
      cssCodeSplit: false,
      rolldownOptions: {
        input: "/panel-fixture.jsx",
        output: {
          entryFileNames: "panel.js",
          assetFileNames: "assets/[name][extname]",
        },
      },
    },
  });
  await writeFile(
    path.join(outDir, "index.html"),
    '<!doctype html><link rel="stylesheet" href="/assets/style.css"><div id="root"></div><script type="module" src="/panel.js"></script>',
  );
  server = await preview({
    root,
    configFile: false,
    build: { outDir },
    preview: {
      host: "127.0.0.1",
      port: 0,
      open: false,
      proxy: {
        "/api": {
          target: host.origin,
          ws: true,
          changeOrigin: true,
          headers: host.headers,
        },
      },
    },
  });
  const engines = await playwright();
  const engine = process.env.PLAYWRIGHT_BROWSER ?? "chromium";
  assert.ok(
    ["chromium", "webkit"].includes(engine),
    "PLAYWRIGHT_BROWSER must be chromium or webkit",
  );
  browser = await engines[engine].launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error("PAGE ERROR", error.message);
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`);
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  await page
    .getByText(/^(轨迹|Trajectory)$/, { exact: true })
    .waitFor()
    .catch(async (error) => {
      console.error(await page.locator("body").innerText());
      throw error;
    });
  await page
    .getByRole("button", { name: "插件面板", exact: true })
    .click({ timeout: 30000 })
    .catch(async (error) => {
      console.error(await page.locator("body").innerText());
      throw error;
    });
  await page.getByRole("button", { name: /mind-dsh-trusted-table/ }).click();
  await page.getByRole("button", { name: "授权并打开", exact: true }).click();
  const frame = page.frameLocator("iframe");
  await frame.getByRole("button", { name: "Run table", exact: true }).waitFor();
  assert.equal(
    await frame.locator("body").evaluate(() => {
      try {
        void parent.document.body;
        return false;
      } catch {
        return true;
      }
    }),
    true,
    "sandbox must deny parent DOM",
  );

  await frame
    .getByRole("button", { name: "Run table", exact: true })
    .click({ timeout: 30000 });
  await frame.locator("tbody tr").first().waitFor();
  assert.equal(await frame.locator("tbody tr").count(), 3);
  await frame
    .getByRole("button", { name: "Insert table query", exact: true })
    .click();
  await page.waitForFunction(() =>
    document
      .querySelector("[data-composer-input]")
      ?.textContent.includes("Show the synthetic table"),
  );
  await frame
    .getByRole("button", { name: "Set five rows", exact: true })
    .click();
  await frame.locator("input").evaluate(
    (input) =>
      new Promise((resolve, reject) => {
        const deadline = Date.now() + 10000;
        const poll = () => {
          if (input.value === "5") resolve();
          else if (Date.now() > deadline)
            reject(new Error("Configuration did not sync"));
          else setTimeout(poll, 20);
        };
        poll();
      }),
  );
  await page.waitForFunction(
    () => [...document.querySelectorAll("iframe")].length === 1,
  );
  await page.getByRole("button", { name: "撤销界面授权", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelectorAll("iframe").length === 0,
  );
  await page.getByRole("button", { name: "授权并打开", exact: true }).click();
  await frame.getByRole("button", { name: "Run table", exact: true }).waitFor();
  await rpc("pluginManager/setBundleEnabled", {
    name: "mind-dsh-trusted-table",
    enabled: false,
  });
  await page.waitForFunction(
    () => document.querySelectorAll("iframe").length === 0,
    null,
    { timeout: 15000 },
  );

  await page.getByRole("button", { name: "关闭插件面板", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "插件面板", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(genericId) }).click();
  await page.getByRole("button", { name: "授权并打开", exact: true }).click();
  await frame
    .getByRole("button", { name: "Native config page", exact: true })
    .click();
  await frame
    .getByRole("button", { name: "Native clicked page", exact: true })
    .waitFor();
  const bounds = await page.locator("iframe").boundingBox();
  assert.ok(
    bounds.x >= 0 && bounds.x + bounds.width <= 390,
    "narrow iframe stays inside viewport",
  );
  await frame
    .getByRole("button", { name: "Native clicked page", exact: true })
    .press("Escape");
  await page.waitForFunction(
    () => document.querySelectorAll("iframe").length === 0,
  );
  await page.getByRole("button", { name: "插件面板", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(genericId) }).click();
  await frame
    .getByRole("button", { name: "Native config page", exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "授权并打开", exact: true }).count(),
    0,
    "reopen retains consent",
  );
  const next = await host.rpc("session/create", {});
  await page.evaluate((id) => window.openSession(id), next.sessionId);
  await page.locator("iframe").waitFor({ state: "detached" });
  await page.locator("[data-composer-input]").waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.doesNotMatch(
    await page.locator("[data-composer-input]").innerText(),
    /Show the synthetic table/,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS real session → consent → table tool result/draft/config → revoke/disable → native config page → narrow viewport → Escape/reopen → switch session",
  );
} finally {
  await browser?.close();
  await server?.close();
  await host?.stop();
  await provider.close();
  await rm(dir, { recursive: true, force: true });
}
