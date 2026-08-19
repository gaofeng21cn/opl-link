import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { computeConfigDigest, readContentLock, validateContentLock } from '../dist/index.js';

const packageRoot = path.resolve(import.meta.dirname, '..');
const repositoryRoot = path.resolve(packageRoot, '../..');
const rootBytes = fs.readFileSync(path.join(repositoryRoot, 'release-cohort.json'));
const packageBytes = fs.readFileSync(path.join(packageRoot, 'release-cohort.json'));
const rootValue = JSON.parse(rootBytes.toString('utf8')) as Record<string, unknown>;

test('packages the exact root release cohort and validates its complete digest', () => {
  assert.deepEqual(packageBytes, rootBytes);
  const lock = readContentLock(rootValue);
  assert.equal(lock.config_digest, computeConfigDigest(lock));
  assert.deepEqual(validateContentLock(rootValue, JSON.parse(packageBytes.toString('utf8'))), lock);
});

test('rejects release cohort field, summary, and legacy-shape drift', () => {
  const changedSummary = {
    ...rootValue,
    config_summary: {
      ...(rootValue.config_summary as Record<string, unknown>),
      warning_threshold: 14,
    },
  };
  assert.throws(() => readContentLock(changedSummary), /config digest does not match/);

  const legacyShape = { ...rootValue } as Record<string, unknown>;
  delete legacyShape.cohort_id;
  delete legacyShape.protocol_version;
  legacyShape.cohort = 'ably-validation-20260819';
  legacyShape.protocol = 'opl_remote_transport.v1';
  assert.throws(() => readContentLock(legacyShape), /cohort_id is required/);

  const drifted = { ...rootValue, config_digest: 'sha256:' + '0'.repeat(64) };
  assert.throws(() => validateContentLock(rootValue, drifted), /config digest does not match/);
});
