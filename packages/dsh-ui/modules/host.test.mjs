import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createPanelController, tableId } from "./host.mjs";

function fixture(t, id = "sample-config") {
  const storage = new Map();
  const disposers = [];
  t.after(() => disposers.forEach((dispose) => dispose()));
  for (const [key, value] of Object.entries({
    window: new EventTarget(),
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() =>
      original
        ? Object.defineProperty(globalThis, key, original)
        : delete globalThis[key],
    );
  }
  const version = "1.2.0";
  const plugin = { id, version, digest: "a".repeat(64) };
  const catalog = { profileId: "profile", plugins: [plugin] };
  const script = Buffer.from("/* approved */");
  const resource = {
    reference: "plugins/sample/client.js",
    packageName: id,
    version,
    kind: "script",
    mimeType: "text/javascript",
    size: script.length,
    sha256: createHash("sha256").update(script).digest("hex"),
    bodyBase64: script.toString("base64"),
  };
  const loaded = {
    resources: [resource],
    packages: { [id]: version },
    boot: { entries: [] },
    facade: "",
  };
  const rpc = {
    async call(_channel, method) {
      if (method === "mind/ui-modules/catalog")
        return { ok: true, value: structuredClone(catalog) };
      if (method === "mind/ui-modules/load") return { ok: true, value: loaded };
      assert.fail("unexpected Host method " + method);
    },
  };
  const inserts = [];
  const binding = {
    ctx: {},
    eventSource: { getSnapshot: () => ({ entries: [] }) },
  };
  const ctx = {
    sessions: { binding: () => binding },
    conversation: {
      input: {
        for: () => ({
          actions: {
            captureInsertion: () => 1,
            insertText: (text, pos) => !!inserts.push([text, pos]),
          },
        }),
      },
    },
  };
  async function create(projectId = 7) {
    const controller = createPanelController(ctx, { projectId, rpc });
    disposers.push(controller.watch());
    await controller.refresh();
    return {
      controller,
      item: () => controller.getSnapshot().plugins[0],
      open: () =>
        controller.open(
          controller.getSnapshot().plugins[0],
          "session",
          new AbortController().signal,
        ),
    };
  }
  return { create, binding, resource, rpc, catalog, plugin, inserts };
}

test("consent binds project, profile and digest, and refresh revokes prior actions", async (t) => {
  const f = fixture(t);
  const view = await f.create();
  await assert.rejects(view.open(), /失效/);
  view.controller.permission(view.item(), true);
  const frame = await view.open();
  assert.equal(
    frame.payload.scripts["plugins/sample/client.js"],
    "/* approved */",
  );
  assert.deepEqual(Object.keys(frame.payload).sort(), [
    "boot",
    "facade",
    "pluginId",
    "scripts",
    "type",
  ]);
  await assert.rejects((await f.create(8)).open(), /失效/);
  await (await f.create()).open();
  f.catalog.profileId = "next-profile";
  await assert.rejects((await f.create()).open(), /失效/);
  f.catalog.profileId = "profile";
  f.plugin.digest = "b".repeat(64);
  await view.controller.refresh();
  await assert.rejects(view.open(), /失效/);
  await assert.rejects(frame.action("insert", "old"), /失效/);
  assert.deepEqual(f.inserts, []);
});

test("a panel can insert bounded text only while its original session is bound", async (t) => {
  const f = fixture(t);
  const view = await f.create();
  view.controller.permission(view.item(), true);
  const frame = await view.open();
  await frame.action("insert", "draft");
  for (const [action, value] of [
    ["insert", "a".repeat(4097)],
    ["insert", {}],
    ["configure", 3],
    ["openPage", { page: "table-results" }],
    ["query"],
    ["session/prompt"],
  ])
    await assert.rejects(frame.action(action, value), /无效|未授权/);
  f.binding.ctx = {};
  await assert.rejects(frame.action("insert", "late"), /失效/);
  assert.deepEqual(f.inserts, [["draft", 1]]);
});

test("a revoked in-flight load cannot publish the verified bootstrap", async (t) => {
  const f = fixture(t);
  const view = await f.create();
  view.controller.permission(view.item(), true);
  const loading = view.open();
  view.controller.permission(view.item(), false);
  await assert.rejects(loading, /失效/);
  view.controller.permission(view.item(), true);
  f.resource.sha256 = "b".repeat(64);
  await assert.rejects(view.open(), /digest mismatch/);
});

test("table cannot choose a URL, configure another namespace or write after a disable", async (t) => {
  const f = fixture(t, tableId);
  const view = await f.create();
  view.controller.permission(view.item(), true);
  const frame = await view.open();
  await assert.rejects(
    frame.action("openPage", { page: "https://example.org" }),
    /denied/,
  );
  await assert.rejects(frame.action("configure", { ns: "other" }), /无效/);
  await assert.rejects(frame.action("configure", 11), /无效/);
  await assert.rejects(frame.action("query"), /手动发送/);
  f.catalog.plugins = [];
  await assert.rejects(frame.action("configure", 4), /变更/);
});
