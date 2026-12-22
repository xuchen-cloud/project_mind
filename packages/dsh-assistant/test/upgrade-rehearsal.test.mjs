import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { snapshot, inventory } from './fixtures/upgrade-rehearsal.mjs';

test('rehearsal snapshots preserve bytes and refuse replacement after new writes', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'mind-rehearsal-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), backup = path.join(root, 'backup');
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, 'session.jsonl'), 'old\n');
  if (process.platform !== 'win32') await symlink('session.jsonl', path.join(source, 'relative-link'));
  const before = await inventory(source);
  await snapshot(source, backup);
  assert.deepEqual(await inventory(backup), before);
  await writeFile(path.join(source, 'session.jsonl'), 'old\nnew\n');
  await assert.rejects(snapshot(backup, source), /exist/i);
  assert.equal(await readFile(path.join(source, 'session.jsonl'), 'utf8'), 'old\nnew\n');
  assert.deepEqual(await inventory(backup), before);
});
