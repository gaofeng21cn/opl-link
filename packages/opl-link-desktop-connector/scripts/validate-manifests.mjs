#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frameworkRoot = path.resolve(
  process.env.OPL_FRAMEWORK_ROOT?.trim()
    || path.join(packageRoot, '../../../../../one-person-lab'),
);

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readPackageFile(relativePath) {
  const filePath = path.resolve(packageRoot, relativePath);
  if (filePath !== packageRoot && !filePath.startsWith(`${packageRoot}${path.sep}`)) {
    throw new Error(`Package path escapes its root: ${relativePath}`);
  }
  return fs.readFileSync(filePath);
}

function assertContentLock(manifest) {
  assert.equal(manifest.content_lock.algorithm, 'sha256');
  assert.equal(
    manifest.content_lock.canonicalization,
    'ordered_path_length_file_length_bytes',
  );
  const digest = createHash('sha256');
  for (const relativePath of manifest.content_lock.paths) {
    assert.equal(typeof relativePath, 'string');
    assert.equal(relativePath.startsWith('/'), false);
    assert.equal(relativePath.split('/').includes('..'), false);
    const pathBytes = Buffer.from(relativePath, 'utf8');
    const fileBytes = readPackageFile(relativePath);
    const pathLength = Buffer.allocUnsafe(8);
    const fileLength = Buffer.allocUnsafe(8);
    pathLength.writeBigUInt64BE(BigInt(pathBytes.length));
    fileLength.writeBigUInt64BE(BigInt(fileBytes.length));
    digest.update(pathLength);
    digest.update(pathBytes);
    digest.update(fileLength);
    digest.update(fileBytes);
  }
  assert.equal(manifest.content_lock.digest, `sha256:${digest.digest('hex')}`);
}

const pluginPath = path.join(packageRoot, '.codex-plugin', 'plugin.json');
const manifestPath = path.join(packageRoot, 'opl-package.json');
const npmPackagePath = path.join(packageRoot, 'package.json');
const plugin = readJson(pluginPath);
const manifest = readJson(manifestPath);
const npmPackage = readJson(npmPackagePath);

assert.equal(plugin.name, manifest.package_id);
assert.equal(plugin.version, manifest.version);
assert.equal(plugin.repository, 'https://github.com/gaofeng21cn/opl-link');
assert.equal(plugin.license, 'Apache-2.0');
assert.equal(Object.hasOwn(plugin, 'mcpServers'), false);
assert.equal(Object.hasOwn(plugin, 'apps'), false);
assert.equal(Object.hasOwn(plugin, 'hooks'), false);
assert.equal(npmPackage.files.includes('.codex-plugin/plugin.json'), true);
assert.equal(manifest.codex_surface.plugin_id, manifest.package_id);
assert.equal(
  manifest.codex_surface.plugin_source_path,
  'packages/opl-link-desktop-connector',
);
assert.deepEqual(manifest.entrypoints, [{
  entrypoint_id: 'remote-companion-connector',
  kind: 'remote_companion_connector',
  module_ref: 'dist/index.js',
  export_name: 'createRemoteCompanionConnector',
}]);
assert.equal(manifest.content_lock.paths.includes('.codex-plugin/plugin.json'), true);
assert.equal(manifest.content_lock.paths.includes('dist/index.js'), true);
assertContentLock(manifest);

const normalizerPath = path.join(
  frameworkRoot,
  'src/adapters/integration/agent-package-registry-parts/manifest-normalizers.ts',
);
const schemaRegistryPath = path.join(frameworkRoot, 'src/kernel/schema-registry.ts');
const schemaPath = path.join(
  frameworkRoot,
  'contracts/opl-framework/capability-package-manifest.schema.json',
);
for (const requiredPath of [normalizerPath, schemaRegistryPath, schemaPath]) {
  if (!fs.statSync(requiredPath).isFile()) {
    throw new Error(
      `Framework source is required for manifest validation; set OPL_FRAMEWORK_ROOT: ${requiredPath}`,
    );
  }
}

const [{ normalizeCapabilityPackageManifest }, { assertJsonSchemaPayload }] = await Promise.all([
  import(pathToFileURL(normalizerPath).href),
  import(pathToFileURL(schemaRegistryPath).href),
]);
const schema = readJson(schemaPath);
assert.doesNotThrow(() => assertJsonSchemaPayload({
  schemaId: schema.$id,
  schema,
  sourceRef: 'contracts/opl-framework/capability-package-manifest.schema.json',
}, manifest));

const normalized = normalizeCapabilityPackageManifest(manifest, manifestPath);
assert.deepEqual(normalized.entrypoints, manifest.entrypoints);
assert.equal(normalized.content_lock_paths.includes('dist/index.js'), true);
assert.deepEqual(normalized.configured_codex_plugin_carrier, {
  packageId: manifest.package_id,
  interactionMode: 'headless_internal',
  carrier: {
    kind: 'codex_plugin_manager',
    pluginId: 'opl-link-desktop-connector@opl-link',
    marketplaceSource: 'gaofeng21cn/opl-link',
  },
  executor: {
    route: 'codex_cli',
    requiredSkillIds: [],
  },
  publicationRef: 'ghcr.io/gaofeng21cn/one-person-lab-private-packages/opl-link-desktop-connector:latest-stable',
});

const unlockedManifest = JSON.parse(JSON.stringify(manifest));
unlockedManifest.content_lock.paths = unlockedManifest.content_lock.paths
  .filter((relativePath) => relativePath !== 'dist/index.js');
assert.throws(
  () => normalizeCapabilityPackageManifest(unlockedManifest, manifestPath),
  /Remote companion connector modules must be covered by the Package content lock\./,
);

console.log(JSON.stringify({
  package_id: normalized.package_id,
  version: normalized.version,
  plugin_id: normalized.plugin_id,
  entrypoint: normalized.entrypoints[0],
  framework_root: frameworkRoot,
  content_lock_digest: manifest.content_lock.digest,
}));
