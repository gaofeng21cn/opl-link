import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({
  absWorkingDir: root,
  entryPoints: { main: 'src/main.ts', relay: 'src/relay.ts', container: 'src/container.ts', 'container-health': 'src/container-health.ts', 'qualify-public': 'scripts/qualify-public.ts' },
  outdir: 'dist', outExtension: { '.js': '.mjs' },
  bundle: true, packages: 'external', platform: 'node', target: 'node22', format: 'esm',
  alias: { '@dsh-remote/protocol': path.join(root, 'vendor/dsh-remote/packages/protocol/src/index.ts') },
});
