// Build-time adapter only: provenance is read by Node, never imported by a
// browser entry. Generated /remote exports continue to resolve from npm.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { packages } = JSON.parse(readFileSync(new URL('./provenance.json', import.meta.url), 'utf8'));
const exact = id => new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('/', '\\/')}$`);
const local = file => fileURLToPath(new URL(file, import.meta.url));

export const dshUiAliases = [
  { find: exact('@project-mind/dsh-ui/adapters'), replacement: local('./adapters/index.jsx') },
  ...packages.flatMap(pkg => {
    const replacement = local(pkg.name === '@deepseek-ai/dsh-client-ui-primitives'
      ? './adapters/primitives.tsx' : `./${pkg.entry}`);
    const names = pkg.name.startsWith('@deepseek-ai/dsh-client-')
      ? [pkg.name, `${pkg.name}/client`] : [`${pkg.name}/client`];
    return names.map(name => ({ find: exact(name), replacement }));
  }),
];

// Shared artwork belongs to this adapter's upstream layout, not the host config.
export function isDshFileIconModule(id) {
  return /\/packages\/dsh-ui\/upstream\/client\/ui-primitives\/src\/(?:FileTypeIcon|CodeFileIcon|code-file-icon-artwork|code-file-types)/u.test(id);
}
