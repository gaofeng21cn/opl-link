import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(packageRoot, '../..');
const readBytes = (absolutePath: string): Buffer => fs.readFileSync(absolutePath);
const readJson = (absolutePath: string): Record<string, any> => JSON.parse(readBytes(absolutePath).toString('utf8'));

const rootReleaseCohortPath = path.join(repositoryRoot, 'release-cohort.json');
const packageReleaseCohortPath = path.join(packageRoot, 'release-cohort.json');
const rootReleaseCohort = readBytes(rootReleaseCohortPath);
const packageReleaseCohort = readBytes(packageReleaseCohortPath);
if (!rootReleaseCohort.equals(packageReleaseCohort)) {
  throw new Error('Package release-cohort.json must be an exact byte copy of the repository root release-cohort.json.');
}

const lock = readJson(packageReleaseCohortPath);
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

const canonicalConfig = canonicalJson({
  environment: lock.environment,
  cohort_id: lock.cohort_id,
  protocol_version: lock.protocol_version,
  provider: lock.provider,
  service_origin: lock.service_origin,
  config_summary: lock.config_summary,
});
const configDigest = `sha256:${crypto.createHash('sha256').update(canonicalConfig, 'utf8').digest('hex')}`;
if (lock.config_digest !== configDigest) throw new Error('release-cohort.json config_digest does not match its fields.');
if (lock.protocol_version !== 'opl_remote_transport.v1' || lock.provider !== 'ably') {
  throw new Error('release-cohort.json does not declare the Ably remote transport cohort.');
}
if (!lock.config_summary || typeof lock.config_summary !== 'object' || Array.isArray(lock.config_summary)) {
  throw new Error('release-cohort.json config_summary is required.');
}

const manifest = readJson(path.join(packageRoot, 'opl-package.json'));
const contentLock = manifest.content_lock;
if (!contentLock || contentLock.algorithm !== 'sha256' || contentLock.canonicalization !== 'ordered_path_length_file_length_bytes') {
  throw new Error('opl-package.json content_lock uses an unsupported algorithm.');
}
if (!contentLock.paths.includes('release-cohort.json') || contentLock.paths.includes('content-lock.json')) {
  throw new Error('opl-package.json content_lock must include release-cohort.json and exclude content-lock.json.');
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
console.log(JSON.stringify({ config_digest: configDigest, package_digest: packageDigest, release_cohort_bytes: packageReleaseCohort.length, paths: contentLock.paths }));
