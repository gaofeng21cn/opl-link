import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (relativePath: string): Record<string, any> => JSON.parse(fs.readFileSync(path.join(packageRoot, relativePath), 'utf8'));

const lock = readJson('content-lock.json');
const canonicalConfig = JSON.stringify({
  environment: lock.environment,
  cohort: lock.cohort,
  protocol: lock.protocol,
  provider: lock.provider,
  service_origin: lock.service_origin,
});
const configDigest = `sha256:${crypto.createHash('sha256').update(canonicalConfig, 'utf8').digest('hex')}`;
if (lock.config_digest !== configDigest) throw new Error('content-lock.json config_digest does not match its fields.');

const manifest = readJson('opl-package.json');
const contentLock = manifest.content_lock;
if (!contentLock || contentLock.algorithm !== 'sha256' || contentLock.canonicalization !== 'ordered_path_length_file_length_bytes') {
  throw new Error('opl-package.json content_lock uses an unsupported algorithm.');
}
const digest = crypto.createHash('sha256');
for (const relativePath of contentLock.paths as string[]) {
  const filePath = path.join(packageRoot, relativePath);
  if (!fs.statSync(filePath).isFile()) throw new Error(`Missing content-lock path: ${relativePath}`);
  const pathBytes = Buffer.from(relativePath, 'utf8');
  const fileBytes = fs.readFileSync(filePath);
  const pathLength = Buffer.alloc(8);
  const fileLength = Buffer.alloc(8);
  pathLength.writeBigUInt64BE(BigInt(pathBytes.length));
  fileLength.writeBigUInt64BE(BigInt(fileBytes.length));
  digest.update(pathLength);
  digest.update(pathBytes);
  digest.update(fileLength);
  digest.update(fileBytes);
}
const packageDigest = `sha256:${digest.digest('hex')}`;
if (contentLock.digest !== packageDigest) {
  throw new Error(`opl-package.json content_lock digest mismatch: expected ${packageDigest}, found ${contentLock.digest}`);
}
console.log(JSON.stringify({ config_digest: configDigest, package_digest: packageDigest, paths: contentLock.paths }));
