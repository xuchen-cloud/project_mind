import * as cordis from "@deepseek-ai/cordis";
import { Loader } from "@deepseek-ai/cordis-plugin-loader";
import { startModuleClient } from "./client.mjs";
const nonce = document.currentScript.nonce;
const policy = document.createElement("meta");
policy.httpEquiv = "Content-Security-Policy";
policy.content = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
document.head.append(policy);
let started = false;
addEventListener("message", async (event) => {
  if (
    started ||
    event.source !== parent ||
    event.data?.type !== "mind-ui-start" ||
    !event.ports[0]
  )
    return;
  started = true;
  const port = event.ports[0],
    pending = new Map();
  let active = true,
    client,
    observer,
    nextId = 0;
  addEventListener("keydown", (event) => {
    if (event.key === "Escape") port.postMessage({ type: "close" });
  });
  const send = (value) => {
    if (active) port.postMessage(value);
  };
  const guard =
    (fn) =>
    (...args) => {
      if (!active) throw new Error("UI frame revoked");
      return fn(...args);
    };
  const dispose = async () => {
    active = false;
    observer?.disconnect();
    for (const item of pending.values())
      item.reject(new Error("UI frame revoked"));
    pending.clear();
    await client?.dispose();
    port.close();
  };
  const fail = (error) => {
    send({ type: "error", message: String(error?.message ?? error) });
    void dispose();
  };
  addEventListener("error", (event) => fail(event.error ?? event.message));
  addEventListener("unhandledrejection", (event) => fail(event.reason));
  const request = guard(
    (action, value) =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        send({ type: "action", id, action, value });
      }),
  );
  port.onmessage = async ({ data }) => {
    if (!active) return;
    try {
      if (data.type === "result") {
        const item = pending.get(data.id);
        if (!item) return;
        pending.delete(data.id);
        data.ok
          ? item.resolve(data.value)
          : item.reject(new Error(data.message));
      }
      if (data.type === "dispose") await dispose();
      if (data.type === "sync") await client.sync(data.boot);
    } catch (error) {
      fail(error);
    }
  };
  try {
    const { boot, facade, scripts, pluginId } = event.data;
    const execute = (source) => {
      const script = document.createElement("script");
      script.nonce = nonce;
      script.textContent = source;
      document.head.append(script);
      script.remove();
      if (!active) throw new Error("Frame script failed");
    };
    if (window.__TAURI_INTERNALS__ || window.__TAURI__)
      throw new Error("Native bridge present in plugin frame");
    execute(facade);
    const loadBundle = async (reference) => {
      if (
        !Object.hasOwn(scripts, reference) ||
        typeof scripts[reference] !== "string"
      )
        throw new Error(`Unapproved script ${reference}`);
      execute(scripts[reference]);
    };
    const bootstrap = boot.entries.find(
      (row) => row.id === "@deepseek-ai/dsh-client-modules",
    );
    if (!bootstrap) throw new Error("Missing module bootstrap");
    await loadBundle(bootstrap.url);
    const container = document.createElement("div");
    document.body.append(container);
    client = await startModuleClient({
      target: globalThis.__ModuleLoader__,
      boot,
      Context: cordis.Context,
      Loader,
      staticModules: [{ id: "@deepseek-ai/cordis", factory: () => cordis }],
      loadBundle,
      resolveAsset: () => {
        throw new Error("Frame assets unavailable");
      },
      container,
      configure: async (ctx) => {
        ctx.reflect.provide("mindPanelActions", {
          guard,
          insert: (value) => request("insert", value),
        });
        if (pluginId === "mind-dsh-trusted-table")
          ctx.reflect.provide("mindTableActions", {
            guard,
            query: () => request("query"),
            insert: (value) => request("insert", value),
            configure: (value) => request("configure", value),
            openPage: (value) => {
              if (value?.page !== "table-results")
                throw new Error("Navigation denied");
              return request("openPage", { page: "table-results" });
            },
          });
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
            root.slots.onEntryError((_key, _entry, error) => fail(error));
            root.slots.register(
              {
                name: "root",
                children: {
                  "plugins.bundle.config": { kind: "keyed", scope: "root" },
                  "mind.table": { kind: "single", scope: "root" },
                  "mind.panel": { kind: "list", scope: "root" },
                },
              },
              ({ renderSlot }) => [
                renderSlot(
                  "plugins.bundle.config",
                  { view: "page" },
                  { entryKey: pluginId },
                ),
                renderSlot("mind.table", {}),
                renderSlot("mind.panel", {}),
              ],
            );
          },
        });
      },
    });
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    if (!active) {
      await client.dispose();
      return;
    }
    if (
      !client.ctx.slots.entries("plugins.bundle.config").length &&
      !client.ctx.slots.entries("mind.table").length &&
      !client.ctx.slots.entries("mind.panel").length
    )
      throw new Error("No registered UI contribution");
    if (!container.childNodes.length)
      throw new Error("UI contribution did not mount");
    observer = new ResizeObserver(() =>
      send({ type: "resize", height: document.documentElement.scrollHeight }),
    );
    observer.observe(container);
    send({ type: "ready" });
  } catch (error) {
    fail(error);
  }
});
