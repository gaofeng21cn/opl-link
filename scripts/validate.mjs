import { readdir, readFile, access, realpath } from 'node:fs/promises';
import path from 'node:path';
const root = process.cwd();
async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || ['node_modules', 'Pods', 'DerivedData', 'dist'].includes(entry.name)) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(file));
    else files.push(file);
  }
  return files;
}
const files = await walk(root);
for (const file of files) {
  if (file.endsWith('.json') || file.endsWith('Package.resolved')) JSON.parse(await readFile(file, 'utf8'));
  if (file.endsWith('.md')) {
    const content = await readFile(file, 'utf8');
    for (const match of content.matchAll(/\]\(([^\s)]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || /^[a-z]+:/i.test(target)) continue;
      await access(path.resolve(path.dirname(await realpath(file)), decodeURIComponent(target)));
    }
  }
}
for (const file of [
  'project.yml', 'Sources/OPLLink/Info.plist', 'Resources/Assets.xcassets/AppIcon.appiconset/Contents.json',
  'service/package.json', 'service/package-lock.json', 'service/src/main.ts', 'service/Dockerfile',
  'service/vendor/dsh-remote/source.json', '.github/workflows/link-service.yml',
  'host/package.json', 'host/package-lock.json', 'host/src/cli.ts',
  'host/vendor/dsh-remote/provenance.json', '.github/workflows/link-host.yml',
  'Sources/OPLLinkMenuBar/OPLLinkMenuBarApp.swift', 'scripts/build-macos-app.sh',
]) await access(path.join(root, file));
console.log('JSON, local document links and required native/Relay resources are valid.');
