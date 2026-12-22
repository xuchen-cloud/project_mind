// Run with the extracted upstream directory at the pinned revision as argument.
import { createHash } from 'node:crypto';
import { readFile, writeFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const revision = '8d7bdb5355642ed3e16edf7dbbb5caca56c69c30';
const target = fileURLToPath(new URL('.', import.meta.url));
const source = process.argv[2];
const banner = `/*! gpt-mermaid 1.0.2 | MIT | https://github.com/edwardwonggang/gpt-mermaid/tree/${revision} */\n`;
for (const [file, hash] of [
  ['gpt-mermaid.runtime.min.js', '32e4a472d8d65ef573ef221b7c9f25bc2bc66ec74a8ff9ba21d94fa5280822e9'],
  ['gpt-mermaid.esm.js', 'ef8e4d9eb6d561127b38bc2a75a9a419ae4ba533ed511ef8fd626015fb4ad182'],
]) {
  const input = await readFile(join(source, 'dist', file), 'utf8');
  if (createHash('sha256').update(input).digest('hex') !== hash) throw Error('Unexpected upstream file: ' + file);
  // Use a module-local export instead of writing the classic script's window.mermaid.
  const output = file.includes('runtime')
    ? banner + input.replace('globalThis.mermaid=globalThis.__esbuild_esm_mermaid_nm.mermaid.default;', 'export default __esbuild_esm_mermaid_nm.mermaid.default;')
    // Gantt measures the whole offscreen document by default. Use the same
    // compact layout width as flowcharts in both editors and during export.
    : input.replace('gantt: { useMaxWidth: false }', 'gantt: { useMaxWidth: false, useWidth: 640, fontSize: 14, sectionFontSize: 14 }');
  await writeFile(join(target, file.replace(/\.js$/, '.mjs')), output);
}
for (const file of ['LICENSE', 'NOTICE.md', 'THIRD_PARTY_NOTICES.md', 'LICENSES']) {
  await cp(join(source, file), join(target, file), { recursive: true });
}
