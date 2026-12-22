import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = file => readFileSync(path.join(root, file), 'utf8');
const client = JSON.parse(read('packages/dsh-ui/package.json'));

function imports(folder) {
  return readdirSync(path.join(root, folder), { recursive: true })
    .filter(name => /\.[cm]?[jt]sx?$/.test(name) && !/\.(test|spec)\./.test(name) && !name.split(path.sep).includes('node_modules'))
    .flatMap(name => {
      const file = path.join(folder, name);
      return ts.preProcessFile(read(file), true, true).importedFiles.map(({ fileName }) => ({
        file, id: fileName, absolute: path.resolve(root, path.dirname(file), fileName),
      }));
    });
}

test('the application owns only the public client dependency', () => {
  const app = JSON.parse(read('package.json'));
  const packages = Object.keys({ ...app.dependencies, ...app.devDependencies });
  assert.deepEqual(packages.filter(id => id.startsWith('@deepseek-ai/')), []);
  assert.ok(app.dependencies[client.name]);
  const lock = JSON.parse(read('package-lock.json')).packages;
  assert.equal(lock['node_modules/@deepseek-ai/dsh-office-kit'].resolved, 'packages/dsh-assistant/vendor/dsh-office-kit');
  assert.equal(lock['packages/dsh-assistant/vendor/dsh-office-kit'].version, client.version);
  assert.equal(JSON.parse(read('packages/dsh-ui/provenance.json')).tag, 'dsh-v' + client.version);
  for (const [id, version] of Object.entries(client.dependencies)) {
    if (id.startsWith('@deepseek-ai/dsh-')) assert.equal(version, client.version, id);
  }
});

test('Mind imports only exported DSH client entry points', () => {
  const entries = new Set(Object.keys(client.exports).map(key => client.name + key.slice(1)));
  for (const { file, id, absolute } of imports('src')) {
    if (id.startsWith(client.name + '/')) assert.ok(entries.has(id), file + ': ' + id);
    assert.ok(!id.startsWith('@deepseek-ai/') && !absolute.startsWith(path.join(root, 'packages/dsh-')), file + ': ' + id);
  }
});

test('the embedded client never imports application source', () => {
  for (const folder of ['adapters', 'preview', 'file-icons', 'upstream']) {
    for (const { file, id, absolute } of imports('packages/dsh-ui/' + folder)) {
      assert.ok(!absolute.startsWith(path.join(root, 'src') + path.sep), file + ': ' + id);
    }
  }
});
