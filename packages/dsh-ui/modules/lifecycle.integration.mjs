import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import {
  launch,
  waitFor,
} from "../../dsh-assistant/test/fixtures/launch-runtime.mjs";
import { startLocalProvider } from "../../dsh-assistant/test/fixtures/local-provider.mjs";
import { startModuleClient } from "./client.mjs";
import { createPluginAdmission } from "./admission.mjs";
const require = createRequire(
  new URL("../../dsh-assistant/package.json", import.meta.url),
);
const cordis = require("@deepseek-ai/cordis");
const { Loader } = require("@deepseek-ai/cordis-plugin-loader");
const sample = path.resolve(import.meta.dirname, "sample-table");
const sampleId = "mind-dsh-trusted-table";
const selected = new Set([
  "@deepseek-ai/dsh-client-modules",
  "@deepseek-ai/dsh-client-ui-react",
  "@deepseek-ai/dsh-client-ui-slots",
  "@deepseek-ai/dsh-client-ui-renderer",
  sampleId,
]);
// Project the approved official graph, retaining its exact rows and resource references.
const projectGraph = (graph) => ({
  ...graph,
  entries: graph.entries.filter((r) => selected.has(r.id)),
  batches: graph.entries
    .filter((r) => selected.has(r.id))
    .map((r) => ({
      phase: "bootstrap",
      url: r.url,
      rev: r.rev,
      entries: [r.id],
    })),
});

test(
  "real Host installs, runs and removes a trusted official module without rebuilding Mind",
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mind-module-"));
    const project = {
      id: 7,
      name: "Isolated modules",
      directory: path.join(dir, "project"),
    };
    const bodies = [];
    const provider = await startLocalProvider({
      onSyntheticRequest: (body) => bodies.push(body),
    });
    let host, client, dom, admission;
    let scope = {
      workspaceId: 1,
      projectId: 7,
      sessionId: "pending",
      generation: 1,
    };
    const navigation = [];
    const drafts = new Map();
    const rpc = async (method, args) => {
      const r = await fetch(`${host.origin}/api/${method}`, {
        method: "POST",
        redirect: "error",
        headers: { ...host.headers, "content-type": "application/json" },
        body: JSON.stringify({
          type: "client-request",
          rpcId: randomUUID(),
          method,
          payload: { args },
        }),
      });
      const e = await r.json();
      assert.equal(e.result.ok, true, JSON.stringify(e.result));
      return e.result.value;
    };
    const graph = async () => {
      const html = await fetch(host.origin, {
        redirect: "error",
        headers: host.headers,
      }).then((r) => r.text());
      const parsed = new JSDOM(html);
      const scripts = [
        ...parsed.window.document.querySelectorAll("script:not([src])"),
      ].map((s) => s.textContent);
      const boot = JSON.parse(
        scripts
          .find((s) => s.startsWith('globalThis["__DSH_BOOT__"]'))
          .split(" = ")[1],
      );
      const facade = scripts.find((s) => s.includes("const pendingQueue=[]"));
      parsed.window.close();
      return { boot: projectGraph(boot), facade };
    };
    const mount = async ({ actionsAvailable = true, corrupt = false } = {}) => {
      const { boot, facade } = await graph();
      dom = new JSDOM('<div id="root"></div>', {
        url: "https://isolated.invalid",
        runScripts: "outside-only",
        pretendToBeVisual: true,
      });
      const w = dom.window;
      w.structuredClone = structuredClone;
      w.queueMicrotask = queueMicrotask;
      w.reportError = (error) => {
        console.error("CLIENT ERROR", error);
      };
      for (const key of [
        "fetch",
        "XMLHttpRequest",
        "WebSocket",
        "Worker",
        "EventSource",
      ])
        Object.defineProperty(w, key, { value: undefined });
      assert.equal(w.__TAURI_INTERNALS__, undefined);
      assert.equal(w.process, undefined);
      w.eval(facade);
      const readResource = async (reference) => {
        const response = await fetch(new URL(reference, host.origin), {
          redirect: "error",
          headers: host.headers,
        });
        assert.equal(response.status, 200);
        const parts = [];
        let size = 0;
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 8 * 1024 * 1024)
              throw new Error("Approved artifact budget exceeded");
            parts.push(value);
          }
        } finally {
          await reader.cancel();
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const part of parts) {
          bytes.set(part, offset);
          offset += part.length;
        }
        return {
          bytes,
          mimeType: response.headers.get("content-type").split(";")[0],
        };
      };
      // Trusted test approval: freeze Host artifact bytes first; every later load is independently checked.
      const approved = new Map();
      for (const row of boot.entries) {
        const item = await readResource(row.url);
        approved.set(row.url, {
          reference: row.url,
          packageName: row.id,
          version: row.id === sampleId ? "1.0.0" : "0.3.0-rc.4",
          kind: "script",
          mimeType: item.mimeType,
          size: item.bytes.length,
          sha256: createHash("sha256").update(item.bytes).digest("hex"),
        });
      }
      // React's official package-local chunk dependencies are declared by its registration.
      const react = boot.entries.find(
        (r) => r.id === "@deepseek-ai/dsh-client-ui-react",
      );
      for (const file of (
        await readdir(
          path.join(
            import.meta.dirname,
            "../../dsh-assistant/node_modules/@deepseek-ai/dsh-client-ui-react/lib",
          ),
        )
      ).filter((f) => /^client\..*\.js$/.test(f))) {
        const reference = `plugins/@deepseek-ai/dsh-client-ui-react/${file}?rev=${react.rev}`;
        if (approved.has(reference)) continue;
        const item = await readResource(reference);
        approved.set(reference, {
          reference,
          packageName: react.id,
          version: "0.3.0-rc.4",
          kind: "script",
          mimeType: item.mimeType,
          size: item.bytes.length,
          sha256: createHash("sha256").update(item.bytes).digest("hex"),
        });
      }
      admission = await createPluginAdmission({
        scope,
        getScope: () => scope,
        packages: Object.fromEntries(
          boot.entries.map((r) => [
            r.id,
            r.id === sampleId ? "1.0.0" : "0.3.0-rc.4",
          ]),
        ),
        resources: [...approved.values()],
        readResource: async (reference) => {
          const item = await readResource(reference);
          if (corrupt && reference.includes(`${sampleId}/client.js`))
            item.bytes[0] ^= 1;
          return item;
        },
        executeBundle: (text) => w.eval(text),
        createAssetUrl: () => {
          throw new Error("No sample assets");
        },
        revokeAssetUrl() {},
        navigate: (intent) => navigation.push(intent),
      });
      await admission.loadBundle(
        boot.entries.find((r) => r.id === "@deepseek-ai/dsh-client-modules")
          .url,
      );
      const currentAdmission = admission;
      let mountedClient;
      const assertActive = currentAdmission.guard(() => {});
      const actions = {
        guard: admission.guard,
        insert: admission.guard((text) => drafts.set(scope.sessionId, text)),
        openPage: admission.openPage,
        configure: admission.guard(async (value) => {
          await rpc("settings/update", {
            ns: "mind-trusted-table",
            patch: { defaultRows: value },
          });
          assertActive();
          const next = (await graph()).boot;
          assertActive();
          await mountedClient.sync(next);
        }),
        query: admission.guard(async () => {
          const callId = randomUUID();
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
            sessionId: scope.sessionId,
            requestId: randomUUID(),
            mode: "queue",
            content: [{ type: "text", text: "Run the synthetic table tool." }],
          });
          const message = await waitFor(
            () =>
              bodies
                .flatMap((b) => b.messages)
                .find((m) => m.role === "tool" && m.tool_call_id === callId),
            "real tool result",
          );
          const content =
            typeof message.content === "string"
              ? message.content
              : message.content.map((b) => b.text ?? "").join("");
          return JSON.parse(content).rows;
        }),
      };
      client = await startModuleClient({
        target: w.__ModuleLoader__,
        boot,
        staticModules: [{ id: "@deepseek-ai/cordis", factory: () => cordis }],
        Context: cordis.Context,
        Loader,
        loadBundle: admission.loadBundle,
        resolveAsset: admission.resolveAsset,
        container: w.document.getElementById("root"),
        configure: async (ctx) => {
          if (actionsAvailable)
            ctx.reflect.provide("mindTableActions", actions);
          await ctx.plugin({
            inject: ["slots"],
            apply(root) {
              const empty = {
                key: undefined,
                hooks: {},
                keyedHooks: {},
                props: {},
              };
              const absent = {
                getSnapshot: () => empty,
                subscribe: () => () => {},
              };
              root.slots.installScope("session", {
                current: absent,
                bindingSource: () => absent,
              });
              root.slots.register(
                {
                  name: "root",
                  children: { "mind.table": { kind: "single", scope: "root" } },
                },
                ({ renderSlot }) => renderSlot("mind.table", {}),
              );
            },
          });
        },
      });
      mountedClient = client;
      return w;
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
      const install = await rpc("pluginManager/installBundle", {
        spec: sample,
        options: { enabled: true },
      });
      assert.equal(install.packageResult.exitCode, 0);
      assert.equal(install.application, "applied", JSON.stringify(install));
      scope = {
        ...scope,
        sessionId: (await host.rpc("session/create", {})).sessionId,
      };
      const w = await mount();
      const click = (text) => {
        const button = [...w.document.querySelectorAll("button")].find(
          (b) => b.textContent === text,
        );
        assert.ok(button, text);
        button.click();
      };
      click("Insert table query");
      assert.equal(drafts.get(scope.sessionId), "Show the synthetic table");
      click("Open table results");
      assert.equal(navigation[0].page, "table-results");
      click("Run table");
      await waitFor(
        () => w.document.querySelectorAll("tbody tr").length === 3,
        "table card",
      );
      click("Sort value");
      await waitFor(
        () =>
          w.document.querySelector("tbody tr td:last-child").textContent ===
          "1",
        "sorted table",
      );
      click("Set five rows");
      await waitFor(
        () => w.document.querySelector("input").value === "5",
        "synced persisted configuration",
      );
      await waitFor(
        () => provider.requests.every((r) => r.outcome !== "streaming"),
        "tool turn complete",
      );
      click("Run table");
      await waitFor(
        () => w.document.querySelectorAll("tbody tr").length === 5,
        "updated default reaches real tool execution",
      );
      await waitFor(
        () =>
          provider.requests.every((request) => request.outcome !== "streaming"),
        "updated tool turn complete",
      );
      assert.equal(
        w.document.querySelectorAll("style[data-mind-table]").length,
        1,
      );
      const staleInsert = admission.guard((text) =>
        drafts.set(scope.sessionId, text),
      );
      scope = { ...scope, projectId: 8, generation: 2 };
      assert.throws(() => staleInsert("stale"), /expired/);
      assert.equal(
        drafts.has(scope.sessionId) && drafts.get(scope.sessionId) === "stale",
        false,
      );
      await client.dispose();
      client = undefined;
      assert.equal(
        w.document.querySelectorAll("style[data-mind-table]").length,
        0,
      );
      dom.window.close();
      await assert.rejects(
        mount({ actionsAvailable: false }),
        /did not activate/,
      );
      admission.revoke();
      dom.window.close();
      await assert.rejects(mount({ corrupt: true }), /digest mismatch/);
      admission.revoke();
      dom.window.close();
      // Reconnect uses the existing Host and profile, preserving the configured rows.
      scope = { ...scope, projectId: 7, generation: 3 };
      let reconnected = await mount();
      assert.equal(reconnected.document.querySelector("input").value, "5");
      const disabledCallback = admission.guard(() =>
        drafts.set(scope.sessionId, "disabled"),
      );
      admission.revoke();
      const disabled = await rpc("pluginManager/setBundleEnabled", {
        name: sampleId,
        enabled: false,
      });
      assert.equal(disabled.application, "applied");
      await client.sync((await graph()).boot);
      await waitFor(
        () => !reconnected.document.querySelector("table"),
        "disabled view removed",
      );
      assert.equal(
        reconnected.document.querySelectorAll("style[data-mind-table]").length,
        0,
      );
      assert.equal(client.modules.loadCache.has(sampleId), false);
      assert.throws(() => disabledCallback(), /revoked/);
      await client.dispose();
      client = undefined;
      dom.window.close();
      const enabled = await rpc("pluginManager/setBundleEnabled", {
        name: sampleId,
        enabled: true,
      });
      assert.equal(enabled.application, "applied");
      reconnected = await mount();
      assert.ok(reconnected.document.querySelector("table"));
      assert.equal(reconnected.document.querySelector("input").value, "5");
      admission.revoke();
      await client.dispose();
      client = undefined;
      dom.window.close();
      await host.stop();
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
      scope = { ...scope, generation: 4 };
      reconnected = await mount();
      assert.equal(reconnected.document.querySelector("input").value, "5");
      assert.throws(
        () => admission.rpc("pluginManager/installBundle", {}),
        /denied|Unauthorized|RPC/,
      );
      const removedCallback = admission.guard(() =>
        drafts.set(scope.sessionId, "removed"),
      );
      admission.revoke();
      assert.equal(
        (
          await rpc("pluginManager/setBundleEnabled", {
            name: sampleId,
            enabled: false,
          })
        ).application,
        "applied",
      );
      await client.sync((await graph()).boot);
      const removed = await rpc("pluginManager/removeBundle", {
        name: sampleId,
      });
      assert.equal(removed.packageResult.exitCode, 0);
      assert.equal(removed.application, "applied");
      assert.equal(
        (await graph()).boot.entries.some((r) => r.id === sampleId),
        false,
      );
      assert.equal(
        reconnected.document.querySelectorAll("style[data-mind-table]").length,
        0,
      );
      assert.throws(() => removedCallback(), /revoked/);
    } finally {
      admission?.revoke();
      await client?.dispose();
      dom?.window.close();
      await host?.stop();
      await provider.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  { timeout: 60000 },
);
