import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const filePath = process.argv[2] || 'release-cohort.json';
if (!fs.existsSync(filePath)) {
  if (process.env.CONFIGURATION === 'Release') {
    throw new Error(`Missing canonical release cohort: ${filePath}`);
  }
  console.warn(`Canonical release cohort is not present for ${process.env.CONFIGURATION || 'local'} build.`);
  process.exit(0);
}

const releaseCohort = JSON.parse(fs.readFileSync(filePath, 'utf8'));
assert.equal(releaseCohort.protocol_version, 'opl_remote_transport.v1');
assert.equal(releaseCohort.provider, 'ably');
assert.equal(typeof releaseCohort.environment, 'string');
assert.equal(typeof releaseCohort.cohort_id, 'string');
assert.equal(typeof releaseCohort.service_origin, 'string');
assert.equal(typeof releaseCohort.config_digest, 'string');
assert.equal(typeof releaseCohort.config_summary, 'object');

const expectedDigest = `sha256:${createHash('sha256').update(canonicalJson({
  environment: releaseCohort.environment,
  cohort_id: releaseCohort.cohort_id,
  protocol_version: releaseCohort.protocol_version,
  provider: releaseCohort.provider,
  service_origin: releaseCohort.service_origin,
  config_summary: releaseCohort.config_summary,
})).digest('hex')}`;
assert.equal(releaseCohort.config_digest, expectedDigest);
console.log(`Canonical release cohort validated: ${releaseCohort.config_digest}`);

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}
