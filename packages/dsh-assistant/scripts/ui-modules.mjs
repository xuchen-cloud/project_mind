import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { bootInjections } from "@deepseek-ai/dsh-client-modules";
const official = ["modules", "ui-react", "ui-slots", "ui-renderer"].map(
  (x) => `@deepseek-ai/dsh-client-${x}`,
);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const external = (row) =>
  !row.id.startsWith("@deepseek-ai/") &&
  !row.id.startsWith("@mind/") &&
  row.id !== "dsh-desktop-client-ui";
const limit = 8 * 1024 * 1024;
export function installUiModules(ctx, profileDirectory) {
  const profileId = realpath(profileDirectory).then((value) =>
    hash(`mind-ui-profile\0${value}`),
  );
  async function inspect(id) {
    const filename = ctx.clientModules.clientPath(id);
    if (!filename) throw new Error("Plugin is no longer active");
    let directory = path.dirname(await realpath(filename));
    let manifest;
    while (directory !== path.dirname(directory)) {
      try {
        manifest = JSON.parse(
          await readFile(path.join(directory, "package.json"), "utf8"),
        );
        if (manifest.name === id) break;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      directory = path.dirname(directory);
    }
    if (
      manifest?.name !== id ||
      typeof manifest.version !== "string" ||
      !manifest.version
    )
      throw new Error("Package identity mismatch");
    return {
      filename,
      version: manifest.version,
    };
  }
  async function resource(row, version, reference = row.url) {
    const url = new URL(reference, "http://mind.invalid/");
    if (
      url.origin !== "http://mind.invalid" ||
      !(
        reference === row.url || url.pathname.startsWith(`/plugins/${row.id}/`)
      ) ||
      url.pathname.includes("/../")
    )
      throw new Error("Invalid package resource");
    const response = await ctx.clientModules.fetchBundle(new Request(url));
    if (
      !response.ok ||
      response.headers.get("content-type")?.split(";")[0] !== "text/javascript"
    )
      throw new Error("Unsupported module resource");
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new Error("Module resource exceeds budget");
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    return {
      reference,
      packageName: row.id,
      version,
      kind: "script",
      mimeType: "text/javascript",
      size,
      sha256: hash(body),
      bodyBase64: body.toString("base64"),
    };
  }
  async function artifact(row) {
    const info = await inspect(row.id);
    const item = await resource(row, info.version);
    return {
      ...info,
      item,
      digest: hash(`${row.id}\0${info.version}\0${item.bodyBase64}`),
    };
  }
  // The Host already validated dsh.client and resolved the web graph.
  // A panel cannot import other installed plugins into its approved realm.
  const supported = (row) =>
    (row.inject ?? []).every((id) => official.includes(id));
  for (const operation of ["catalog", "load"])
    ctx.connection.fetch.register({
      path: `/api/mind/ui-modules/${operation}`,
      methods: ["POST"],
      requestBody: "buffered",
      async fetch(request) {
        let rpcId;
        try {
          const envelope = await request.json();
          rpcId = envelope.rpcId;
          const args = envelope.payload?.args?.request;
          if (
            envelope.type !== "client-request" ||
            envelope.method !== `mind/ui-modules/${operation}` ||
            !args ||
            typeof args !== "object" ||
            Array.isArray(args)
          )
            throw new Error("Invalid module request");
          const graph = ctx.clientModules.graph();
          let value;
          if (operation === "catalog") {
            if (Object.keys(args).length)
              throw new Error("Catalog request must be empty");
            const plugins = [];
            for (const row of graph.entries.filter(external)) {
              try {
                const data = await artifact(row);
                plugins.push({
                  id: row.id,
                  version: data.version,
                  digest: data.digest,
                  ...(!supported(row)
                    ? { reason: "Unsupported client module package" }
                    : {}),
                });
              } catch {
                plugins.push({
                  id: row.id,
                  version: "",
                  digest: "",
                  reason: "Client module artifacts are unavailable",
                });
              }
            }
            value = { profileId: await profileId, plugins };
          } else {
            if (Object.keys(args).sort().join(",") !== "digest,id")
              throw new Error("Invalid load request");
            const row = graph.entries.find((row) => row.id === args.id);
            if (!row || !external(row) || !supported(row))
              throw new Error("Plugin is unavailable or unsupported");
            const data = await artifact(row);
            if (data.digest !== args.digest)
              throw new Error("Plugin digest changed");
            const selected = new Set([...official, row.id]);
            const entries = graph.entries.filter((entry) =>
              selected.has(entry.id),
            );
            const boot = {
              rev: graph.rev,
              entries: entries.map((entry) => ({
                id: entry.id,
                url: entry.url,
                rev: entry.rev,
                ...(entry.inject
                  ? { inject: entry.inject.filter((id) => selected.has(id)) }
                  : {}),
                ...(entry.external ? { external: entry.external } : {}),
                ...(entry.immediately ? { immediately: true } : {}),
                ...(entry.id === "mind-dsh-trusted-table" &&
                Number.isInteger(entry.config?.defaultRows)
                  ? { config: { defaultRows: entry.config.defaultRows } }
                  : {}),
              })),
              batches: entries.map((entry) => ({
                phase: "bootstrap",
                url: entry.url,
                rev: entry.rev,
                entries: [entry.id],
              })),
            };
            const resources = [];
            const packages = Object.create(null);
            for (const entry of entries) {
              const info = entry.id === row.id ? data : await inspect(entry.id);
              packages[entry.id] = info.version;
              resources.push(
                entry.id === row.id
                  ? data.item
                  : await resource(entry, info.version),
              );
              if (entry.id === "@deepseek-ai/dsh-client-ui-react") {
                for (const file of await readdir(path.dirname(info.filename))) {
                  if (/^client\.(?!node\.)[\w-]+\.js$/.test(file))
                    resources.push(
                      await resource(
                        entry,
                        info.version,
                        `plugins/${entry.id}/${file}?rev=${entry.rev}`,
                      ),
                    );
                }
              }
            }
            if (
              ctx.clientModules.graph() !== graph ||
              (await artifact(row)).digest !== args.digest
            )
              throw new Error("Plugin changed during load");
            value = {
              boot,
              facade: bootInjections(boot).find(
                (item) => item.kind === "script" && item.placement === "head",
              ).text,
              packages,
              resources,
            };
          }
          return Response.json({
            type: "server-response",
            rpcId,
            result: { ok: true, value },
          });
        } catch (error) {
          return Response.json({
            type: "server-response",
            rpcId,
            result: {
              ok: false,
              error: { message: "UI module request failed" },
            },
          });
        }
      },
    });
}
