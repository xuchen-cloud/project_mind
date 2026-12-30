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
  return /\/packages\/dsh-ui\/upstream\/client\/ui-primitives\/src\/client\/(?:FileTypeIcon|CodeFileIcon|code-file-icon-artwork|code-file-types)/u.test(id);
}

// React DOM stays untouched in Mind, in the adapter itself and in other packages.
// Limit the binding to the static primitives package pinned in provenance.
export function dshUiPlugin() {
  const conversation = local('./upstream/client/ui-conversation/src/client/').replaceAll('\\', '/');
  const primitives = packages.find(pkg => pkg.name === '@deepseek-ai/dsh-client-ui-primitives');
  const prefix = local('./' + primitives.directory + '/src/client/').replaceAll('\\', '/');
  return {
    name: 'mind-dsh-ui',
    enforce: 'pre',
    config: () => ({ resolve: { alias: dshUiAliases } }),
    async load(id) {
      if (id !== '\0virtual:mind-dsh-frame') return;
      const { buildFrame } = await import(/* @vite-ignore */ new URL('./modules/frame-build.mjs', import.meta.url).href);
      return 'export default ' + JSON.stringify(await buildFrame());
    },
    resolveId(source, importer) {
      if (source === 'virtual:mind-dsh-frame') return '\0' + source;
      // Only these two imports customize the blank session. The adapter itself
      // imports the original components and keeps the same editor mounted.
      const owner = importer?.replaceAll('\\', '/');
      if ((source === './EmptyHero.tsx' && owner === conversation + 'skeleton/ConversationContent.tsx') ||
          (source === './skeleton/InputBar.tsx' && owner === conversation + 'apply.ts')) {
        return local('./adapters/conversation-hero.jsx');
      }
      if (source === 'react-dom' && owner?.startsWith(prefix)) {
        return local('./adapters/host-portal.tsx');
      }
    },
  };
}
