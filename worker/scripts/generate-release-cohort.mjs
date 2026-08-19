import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serviceOrigin = (process.env.OPL_LINK_SERVICE_ORIGIN || 'https://validation.invalid').replace(/\/$/, '');
const environment = process.env.OPL_LINK_ENVIRONMENT || 'validation';
const cohortId = process.env.OPL_LINK_COHORT_ID || 'ably-validation-20260819';
const configSummary = {
  active_pair_limit: lockedCohortValue(process.env.OPL_LINK_ACTIVE_PAIR_LIMIT, 20, 'OPL_LINK_ACTIVE_PAIR_LIMIT'),
  warning_threshold: lockedCohortValue(process.env.OPL_LINK_WARNING_THRESHOLD, 15, 'OPL_LINK_WARNING_THRESHOLD'),
  pair_ttl_seconds: 300,
  invitation_default_ttl_seconds: 259200,
  invitation_max_ttl_seconds: 604800,
  manual_code_max_attempts: 5,
  jwt_max_ttl_seconds: 3600,
  idempotency_response_ttl_seconds: 600,
  clock_skew_seconds: Number(process.env.OPL_LINK_CLOCK_SKEW_SECONDS || 30),
};
const digestInput = canonicalJson({
  environment,
  cohort_id: cohortId,
  protocol_version: 'opl_remote_transport.v1',
  provider: 'ably',
  service_origin: serviceOrigin,
  config_summary: configSummary,
});
const configDigest = `sha256:${createHash('sha256').update(digestInput).digest('hex')}`;
const release = {
  environment,
  cohort_id: cohortId,
  protocol_version: 'opl_remote_transport.v1',
  provider: 'ably',
  service_origin: serviceOrigin,
  service_origin_source: process.env.OPL_LINK_SERVICE_ORIGIN ? 'deployment_config' : 'validation_placeholder',
  deployment_state: 'not_live_qualified',
  config_summary: configSummary,
  config_digest: configDigest,
  generation: {
    command: 'npm run release:cohort',
    source: 'OPL_LINK_SERVICE_ORIGIN, OPL_LINK_ENVIRONMENT, OPL_LINK_COHORT_ID and bounded non-secret vars',
  },
};
await writeFile(resolve(root, 'release-cohort.json'), `${JSON.stringify(release, null, 2)}\n`, 'utf8');
console.log(`wrote ${resolve(root, 'release-cohort.json')} ${configDigest}`);

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function lockedCohortValue(value, expected, name) {
  if (value === undefined || value.trim() === '') return expected;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed !== expected) throw new Error(`${name} must remain locked to ${expected}`);
  return expected;
}
