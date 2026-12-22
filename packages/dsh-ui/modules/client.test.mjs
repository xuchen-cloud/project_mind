import test from "node:test";
import assert from "node:assert/strict";
import { startModuleClient } from "./client.mjs";
test("rejects absent official bootstrap rather than inventing a loader", async () => {
  await assert.rejects(
    startModuleClient({ target: {}, boot: {}, staticModules: [] }),
    /official/,
  );
});
