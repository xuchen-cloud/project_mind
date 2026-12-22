import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { waitFor } from './fixtures/launch-runtime.mjs';
import { startLocalProvider } from './fixtures/local-provider.mjs';
import { inventory, snapshot } from './fixtures/upgrade-rehearsal.mjs';

// Explicit old source/dependency tree; never defaults to an installed user app.
const oldRoot = process.env.MIND_REHEARSAL_OLD_ROOT;
test('real rc.2 → rc.4 copy upgrade, interruption and independent rollback', {
  skip: !oldRoot && 'Set MIND_REHEARSAL_OLD_ROOT to an isolated 0029eac assistant tree', timeout: 180000,
}, async t => {
  const current = path.resolve(import.meta.dirname, '..');
  assert.equal(createHash('sha256').update(await readFile(path.join(oldRoot, 'scripts/runtime.mjs'))).digest('hex'),
    '884f2b10d8035c9ee977d3db2ddd4d110d3509d44d5fe06db2d5916bb46d6cf5', 'old entrypoint is exactly 0029eac');
  for (const [root, version] of [[oldRoot, '0.2.0-rc.2'], [current, '0.3.0-rc.4']]) {
    assert.equal(JSON.parse(await readFile(path.join(root, 'node_modules/@deepseek-ai/dsh-base/package.json'))).version, version);
  }
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'mind-upgrade-rehearsal-')));
  const original = path.join(root, 'original'), backup = path.join(root, 'backup');
  await mkdir(original);
  const project = { id: 5, name: 'synthetic upgrade rehearsal', directory: path.join(root, 'project') };
  await mkdir(project.directory);
  // All associated assets are synthetic. The SQLite fixture is not Mind's production schema.
  await mkdir(path.join(original, 'attachments'));
  await writeFile(path.join(original, 'attachments', 'example.txt'), 'synthetic attachment\n');
  await writeFile(path.join(original, 'plugin-lock.json'), '{"plugins":[]}\n');
  const db = new DatabaseSync(path.join(original, 'associated.sqlite'));
  db.exec("CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('synthetic registry association')");
  db.close();
  const provider = await startLocalProvider();
  const model = { name: 'local', baseUrl: provider.url, modelId: 'trial', apiKey: 'local-integration-key', supportsImage: false };
  // Reuse the transport fixture against the archived old production entrypoint.
  const fixture = await readFile(new URL('./fixtures/launch-runtime.mjs', import.meta.url), 'utf8');
  async function isolatedLauncher(name, runtimeRoot) {
    const launcherFile = path.join(root, name + '-launch.mjs');
    await writeFile(launcherFile, fixture
      .replace("const root = path.resolve(import.meta.dirname, '../..');", `const root = ${JSON.stringify(path.resolve(runtimeRoot))};`)
      .replace('env: { ...process.env,', `env: { ...process.env,
        HOME: ${JSON.stringify(path.join(root, 'home'))},
        XDG_CONFIG_HOME: ${JSON.stringify(path.join(root, 'config'))},
        XDG_DATA_HOME: ${JSON.stringify(path.join(root, 'xdg-data'))},
        XDG_CACHE_HOME: ${JSON.stringify(path.join(root, 'cache'))},
        PROJECT_MIND_DSH_PATCH: '',`));
    return (await import(pathToFileURL(launcherFile))).launch;
  }
  const oldLaunch = await isolatedLauncher('old', oldRoot);
  const launch = await isolatedLauncher('current', current);
  let runtime, sessionId;
  await mkdir(path.join(root, 'home'));
  t.after(async () => {
    try { await runtime?.stop(); } finally {
      await provider.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  const start = async (launcher, bundle, historyOnly = false) => {
    runtime = await launcher(path.join(bundle, 'data'), undefined, historyOnly ? { historyOnly: true } : model,
      project, path.join(bundle, 'profile'));
  };
  const stop = async () => { await runtime.stop(); runtime = undefined; };
  const rows = () => runtime.rpc('session/list', {}, '_request').then(r => r.items);
  const title = async () => {
    const row = (await rows()).find(r => r.sessionId === sessionId);
    assert.ok(row, 'same session ID survives');
    assert.equal(row.title ?? row.projections.values.title, '旧版回退演练');
  };
  const read = async query => {
    const result = await runtime.rpc('mind/session/inventory', { input: {
      scope: { kind: 'project', projectId: 5 }, contentQuery: query, ids: [sessionId],
    }, authorization: 'isolated-rehearsal' });
    assert.equal(result.page?.totalCount, 1, `history query ${query}: ${JSON.stringify(result.error)}`);
  };
  const prompt = async text => {
    const count = provider.requests.length;
    await runtime.rpc('session/prompt', { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] });
    await waitFor(async () => provider.requests.length > count && !(await rows()).find(r => r.sessionId === sessionId).running, 'local response durably complete');
  };

  await start(oldLaunch, original);
  ({ sessionId } = await runtime.rpc('session/create', {}));
  await runtime.rpc('session/rename', { sessionId, title: '旧版回退演练' });
  await prompt('old rehearsal prompt');
  await stop(); // writer quiesced before every complete snapshot
  const frozen = await inventory(original);
  await snapshot(original, backup);
  assert.deepEqual(await inventory(backup), frozen);

  const candidate = path.join(root, 'candidate');
  await snapshot(backup, candidate);
  await start(launch, candidate, true);
  await title();
  await read('old rehearsal prompt');
  await read('Local test provider reply.');
  await stop();
  assert.deepEqual(await inventory(backup), frozen, 'upgrade never mutates backup');

  // Failure before admitting writes: terminate candidate after migration/read readiness.
  await start(launch, candidate, true);
  const killed = once(runtime.child, 'exit');
  runtime.child.kill('SIGKILL');
  const [code, signal] = await killed;
  assert.equal(code, null);
  assert.equal(signal, 'SIGKILL');
  runtime = undefined;
  const rollback = path.join(root, 'rollback-before-write');
  await snapshot(backup, rollback);
  await start(oldLaunch, rollback);
  await title();
  await prompt('old independent rollback prompt');
  await stop();

  // Upgrade with writes: preserve candidate and original snapshot as separate branches.
  await start(launch, candidate);
  await title();
  await read('old rehearsal prompt');
  await prompt('new upgrade prompt');
  await stop();
  const upgraded = await inventory(candidate);
  assert.notDeepEqual(upgraded, frozen);
  await assert.rejects(snapshot(backup, candidate), /exist/i);
  assert.deepEqual(await inventory(candidate), upgraded, 'old restore cannot overwrite new writes');
  const preserved = path.join(root, 'preserved-new');
  await snapshot(candidate, preserved);
  await start(launch, candidate, true);
  await read('new upgrade prompt');
  await read('old rehearsal prompt');
  // Export actual new branch files for manual reconciliation; no cross-version merge.
  await stop();
  const changedFiles = Object.keys(upgraded).filter(file => frozen[file] !== upgraded[file]);
  assert.ok(changedFiles.length);
  const removedFiles = Object.keys(frozen).filter(file => !Object.hasOwn(upgraded, file));
  assert.ok(changedFiles.some(file => file.includes(sessionId) && file.endsWith('.jsonl.zstd')), 'increment export includes durable session records');
  await writeFile(path.join(root, 'increment-export.json'), JSON.stringify({ sessionId, changedFiles, removedFiles, frozen, upgraded }, null, 2));
  assert.deepEqual(await inventory(preserved), upgraded);
  const fallback = path.join(root, 'rollback-after-write');
  await snapshot(backup, fallback);
  await start(oldLaunch, fallback);
  await title();
  await prompt('old after new writes rollback prompt');
  await stop();
  assert.deepEqual(await inventory(preserved), upgraded, 'old launch did not write new branch');
  assert.deepEqual(await inventory(original), frozen);
  assert.deepEqual(await inventory(backup), frozen);
  assert.equal(createHash('sha256').update(await readFile(path.join(preserved, 'attachments/example.txt'))).digest('hex'), frozen['attachments/example.txt']);
  t.diagnostic(JSON.stringify({ sessionId, old: '0029eac / rc.2', current: 'rc.4', node: process.version,
    snapshotFiles: Object.keys(frozen).length, changedFiles, checks: ['copy upgrade', 'history-only', 'SIGKILL', 'independent old process', 'new writes preserved', 'increment export'] }));
});
