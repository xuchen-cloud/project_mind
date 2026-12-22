// Test-only stopped-writer snapshots. Never accepts an existing restore target.
import { cp, mkdir, readdir, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
export async function inventory(root) {
  const files = {};
  async function walk(directory, prefix = '') {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + entry.name, file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file, name + '/');
      else if (entry.isFile()) files[name] = createHash('sha256').update(await readFile(file)).digest('hex');
      else if (entry.isSymbolicLink()) files[name] = 'symlink:' + await readlink(file);
      else throw new Error(`Unsupported snapshot entry: ${name}`);
    }
  }
  await walk(root);
  return files;
}
export async function snapshot(source, destination) {
  await mkdir(destination); // EEXIST preserves both branches, including new writes.
  for (const name of await readdir(source)) {
    await cp(path.join(source, name), path.join(destination, name), { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
  }
}
