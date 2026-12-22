import { build } from "vite";
import { fileURLToPath } from "node:url";
const local = (name) => fileURLToPath(new URL(name, import.meta.url));
export async function buildFrame() {
  const result = await build({
    configFile: false,
    logLevel: "error",
    resolve: {
      alias: [
        { find: /^node:module$/, replacement: local("./frame-node.mjs") },
        ...["@deepseek-ai/cordis", "@deepseek-ai/cordis-plugin-loader"].map(
          (name) => ({
            find: name,
            replacement: fileURLToPath(import.meta.resolve(name)),
          }),
        ),
      ],
    },
    define: {
      "process.versions.node": '"0.0.0"',
      "process.execArgv": "[]",
      "process.platform": '"browser"',
      "process.env.CORDIS_SHARED": "undefined",
    },
    build: {
      write: false,
      target: "es2022",
      minify: true,
      lib: {
        entry: local("./frame-entry.mjs"),
        name: "MindModuleFrame",
        formats: ["iife"],
      },
      rolldownOptions: { output: { codeSplitting: false } },
    },
  });
  const chunks = (Array.isArray(result) ? result[0] : result).output.filter(
    (item) => item.type === "chunk",
  );
  if (chunks.length !== 1) throw new Error("Frame must be one script");
  return chunks[0].code;
}
