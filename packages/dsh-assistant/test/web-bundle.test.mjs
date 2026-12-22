import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundlePatchFiles, composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot';

const root = fileURLToPath(new URL('..', import.meta.url));
const vendor = path.join(root, 'vendor/dsh-office-kit');
const require = createRequire(new URL('../package.json', import.meta.url));
const read = file => readFile(file, 'utf8');
const json = async file => JSON.parse(await read(file));
const hash = value => createHash('sha256').update(value).digest('hex');
test('official web package and byte-identical Office remote descriptor need no converter', async () => {
  const provenance = await json(path.join(vendor, 'provenance.json'));
  assert.equal(provenance.version, (await json(path.join(root, 'upstream.json'))).dshVersion);
  for (const [file, expected] of Object.entries(provenance.files)) {
    assert.equal(hash(await read(path.join(vendor, file))), expected, file);
  }
  assert.equal(require.resolve('@deepseek-ai/dsh-office-kit/remote'), path.join(vendor, 'lib/typert.remote-client.js'));
  assert.throws(() => require.resolve('@deepseek-ai/dsh-office-kit'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  assert.ok((await import('@deepseek-ai/dsh-office-kit/remote')).default);
  assert.equal(typeof (await import('@deepseek-ai/dsh-web-app')).apply, 'function');
  assert.equal(typeof (await import('@deepseek-ai/dsh-web-app/startup')).apply, 'function');
});

test('official plugin composition preserves Office preview and keeps upstream Office processing disabled', async () => {
  const layers = [];
  for (const name of ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']) {
    const file = require.resolve(`${name}/package.json`);
    const pkg = await json(file);
    for (const patch of bundlePatchFiles(pkg.dsh.bundle)) layers.push(path.resolve(path.dirname(file), patch));
  }
  const warnings = [];
  const current = composeEntries([...layers, path.join(root, 'config/desktop.patch.yml')]
    .map(file => loadOverlayPatches('web-bundle-test', file)), warning => warnings.push(warning));
  assert.deepEqual(warnings, []);
  assert.equal(current.find(row => row.id === 'office-kit').disabled, true);
  assert.ok(current.some(row => row.name === '@deepseek-ai/dsh-client-ui-sidebar-documentpreview' && !row.disabled));
  for (const row of current.filter(row => row.disabled !== true && row.name)) {
    assert.ok(require.resolve(row.name), `active plugin must resolve: ${row.id}`);
  }
});
