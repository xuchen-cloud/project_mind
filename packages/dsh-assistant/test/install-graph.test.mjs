import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const json = async name => JSON.parse(await readFile(new URL(`../${name}`, import.meta.url)));

test('locked install graph excludes the disabled Office converter and every LibreOffice payload', async () => {
  const lock = await json('package-lock.json');
  for (const [location, pkg] of Object.entries(lock.packages)) {
    assert.doesNotMatch(location, /dsh-office-to-pdf|libreoffice/i);
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const dependency of Object.keys(pkg[field] ?? {})) {
        assert.doesNotMatch(dependency, /dsh-office-to-pdf|libreoffice/i, `${location}: ${field}`);
      }
    }
  }
  assert.equal(lock.packages['node_modules/@earendil-works/pi-ai'].version, '1.11.0');
});

test('one official Harness release, with no postinstall rewriting published code', async () => {
  const { dshVersion } = await json('upstream.json');
  const manifest = await json('package.json');
  const lock = await json('package-lock.json');
  assert.equal(manifest.scripts.postinstall, undefined);
  assert.equal(manifest.dependencies['@deepseek-ai/dsh-web-app'], dshVersion);
  const web = lock.packages['node_modules/@deepseek-ai/dsh-web-app'];
  assert.equal(web.version, dshVersion);
  assert.match(web.integrity, /^sha512-/);
  assert.equal(lock.packages['node_modules/@deepseek-ai/dsh-office-kit'].resolved, 'vendor/dsh-office-kit');
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (location.includes('node_modules/@deepseek-ai/dsh-') && !entry.link) {
      assert.equal(entry.version, dshVersion, location);
    }
  }
});
