import { readdir, readFile, access, realpath } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();

async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || ['node_modules', 'Pods', 'DerivedData', 'dist', 'build'].includes(entry.name)) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(file));
    else files.push(file);
  }
  return files;
}

const files = await walk(root);
for (const file of files) {
  if (file.endsWith('.json') || file.endsWith('Package.resolved')) {
    JSON.parse(await readFile(file, 'utf8'));
  }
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
  'Package.swift',
  'project.yml',
  'Sources/OPLLink/Info.plist',
  'Resources/Assets.xcassets/AppIcon.appiconset/Contents.json',
  'Resources/PrivacyInfo.xcprivacy',
  'shared/native-bridge-contract.json',
  'shared/design-tokens.json',
  'shared/strings.zh-CN.json',
  'shared/protocol-vectors.json',
  'scripts/sync-web-bundle.mjs',
  'web/package.json',
  'web/src/native/bridge.ts',
  'android/settings.gradle.kts',
  'android/build.gradle.kts',
  'android/app/build.gradle.kts',
  'android/scripts/check-apk.py',
  'android/scripts/build-release.sh',
  'docs/privacy-policy.md',
  'docs/ios-support.md',
  'docs/app-store-submission.md',
  'service/package.json',
  'service/package-lock.json',
  'service/src/main.ts',
  'service/Dockerfile',
  'service/vendor/dsh-remote/source.json',
  '.github/workflows/link-service.yml',
  '.github/workflows/ci.yml',
  '.github/workflows/release-android.yml',
]) {
  await access(path.join(root, file));
}

const packageSwift = await readFile(path.join(root, 'Package.swift'), 'utf8');
if (/swift-noise|WebRTC/i.test(packageSwift)) {
  throw new Error('Unified Package.swift must not depend on swift-noise or WebRTC.');
}

const androidAppGradle = await readFile(path.join(root, 'android/app/build.gradle.kts'), 'utf8');
if (/link-protocol|link-transport|companion-ui|WebRTC|libproot/i.test(androidAppGradle)) {
  throw new Error('Unified Android thin shell must not reintroduce duplicated core modules or WebRTC.');
}

for (const file of files) {
  if (file.endsWith('scripts/validate.mjs')) continue;
  if (!/\.(md|yml|yaml|json|mjs|js|ts|tsx|swift|kt|kts|sh)$/.test(file) && path.basename(file) !== 'Dockerfile') continue;
  const text = await readFile(file, 'utf8');
  if (/github\.com\/gaofeng21cn\/opl-link-ios\b/i.test(text)) {
    throw new Error(`Stale opl-link-ios GitHub URL found in ${path.relative(root, file)}`);
  }
  if (/github\.com\/gaofeng21cn\/opl-fleet-link\b/i.test(text)) {
    throw new Error(`Retired opl-fleet-link GitHub URL found in ${path.relative(root, file)}; use opl-fleet-bridge.`);
  }
}

console.log('JSON, local document links, shared SSOT contracts, and tri-platform resources are valid.');
