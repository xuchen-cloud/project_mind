import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalizeDirectory } from '../scripts/context-directory.mjs';
import { projectKey } from '../scripts/current-runtime.mjs';

test('canonical native directory spellings share the same migration storage key', () => {
  for (const [native, canonical] of [
    [String.raw`\\?\C:\workspace\项目`, String.raw`C:\workspace\项目`],
    [String.raw`\\?\UNC\server\share\项目`, String.raw`\\server\share\项目`],
  ]) assert.equal(projectKey(normalizeDirectory(native)), projectKey(canonical));
});

test('installation does not modify official DSH dependency files', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
  assert.equal(manifest.scripts.postinstall, undefined);
  for (const name of ['dsh-session-persistence-jsonl', 'dsh-workspace']) {
    const source = await readFile(new URL(`../node_modules/@deepseek-ai/${name}/lib/index.js`, import.meta.url), 'utf8');
    assert.equal(source.includes('_mindNormalizeDirectory'), false);
    assert.equal(source.includes('_stripV'), false);
  }
});
