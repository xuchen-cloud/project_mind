import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { launch } from "./fixtures/launch-runtime.mjs";
import { startLocalProvider } from "./fixtures/local-provider.mjs";
test(
  "UI catalog tracks real installation, disable, restart and removal",
  { timeout: 90000 },
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mind-ui-catalog-"));
    const provider = await startLocalProvider();
    const project = {
      id: 7,
      name: "Modules",
      directory: path.join(dir, "project"),
    };
    await mkdir(project.directory);
    let host;
    const start = () =>
      launch(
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
    const rpc = async (method, args) => {
      const result = await fetch(`${host.origin}/api/${method}`, {
        method: "POST",
        headers: { ...host.headers, "content-type": "application/json" },
        body: JSON.stringify({
          type: "client-request",
          rpcId: "ui-test",
          method,
          payload: { args },
        }),
      }).then((r) => r.json());
      assert.equal(result.type, "server-response");
      assert.equal(result.rpcId, "ui-test");
      return result.result;
    };
    const call = async (op, request) => {
      const r = await rpc(`mind/ui-modules/${op}`, { request });
      assert.equal(r.ok, true, JSON.stringify(r));
      return r.value;
    };
    const id = "mind-dsh-trusted-table";
    try {
      host = await start();
      assert.deepEqual((await call("catalog", {})).plugins, []);
      const installed = await rpc("pluginManager/installBundle", {
        spec: path.resolve(
          import.meta.dirname,
          "../../dsh-ui/modules/sample-table",
        ),
        options: { enabled: true },
      });
      assert.equal(installed.ok, true, JSON.stringify(installed));
      const catalog = await call("catalog", {});
      const plugin = catalog.plugins.find((p) => p.id === id);
      assert.ok(plugin);
      assert.equal(plugin.reason, undefined);
      assert.equal(
        (await rpc("mind/ui-modules/load", { request: { id, digest: "bad" } }))
          .ok,
        false,
      );
      const value = await call("load", { id, digest: plugin.digest });
      assert.equal(value.boot.entries.length, 5);
      assert.ok(value.resources.length > 5);
      assert.ok(value.facade.includes("pendingQueue"));
      await rpc("pluginManager/setBundleEnabled", { name: id, enabled: false });
      assert.deepEqual((await call("catalog", {})).plugins, []);
      assert.equal(
        (
          await rpc("mind/ui-modules/load", {
            request: { id, digest: plugin.digest },
          })
        ).ok,
        false,
      );
      await rpc("pluginManager/setBundleEnabled", { name: id, enabled: true });
      await host.stop();
      host = await start();
      const reopened = await call("catalog", {});
      assert.equal(reopened.profileId, catalog.profileId);
      assert.equal(reopened.plugins[0].digest, plugin.digest);
      await call("load", { id, digest: plugin.digest });
      await rpc("pluginManager/setBundleEnabled", { name: id, enabled: false });
      await rpc("pluginManager/removeBundle", { name: id });
      assert.deepEqual((await call("catalog", {})).plugins, []);
    } finally {
      await host?.stop();
      await provider.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
