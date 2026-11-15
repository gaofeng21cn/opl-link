import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = new URL('../vendor/dsh-remote/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('source.json', root), 'utf8'));
for (const entry of manifest.files) {
  const actual = createHash('sha256').update(await readFile(new URL(entry.path, root))).digest('hex');
  if (actual !== entry.sha256) throw new Error(`Pinned upstream file changed: ${entry.path}`);
}
console.log(`Verified ${manifest.files.length} unchanged MIT upstream files at ${manifest.revision}.`);
