import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AscApiError,
  configureExternalPublicLink,
  createAscClient,
  createAscJwt,
  distributeBuildToExternalGroup,
  loadAscConfig,
  readArchiveVersions,
} from './asc-testflight.mjs';

function makeTempP8Pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  return { privateKeyPem, publicKeyPem };
}

test('createAscJwt signs a valid ES256 JWT verifiable with P-256 public key', () => {
  const { privateKeyPem, publicKeyPem } = makeTempP8Pair();
  const token = createAscJwt({
    issuerId: '11111111-2222-3333-4444-555555555555',
    keyId: 'TESTKEY123',
    privateKeyPem,
    nowSec: 1700000000,
    ttlSec: 600,
  });

  const parts = token.split('.');
  assert.equal(parts.length, 3);

  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.deepEqual(header, { alg: 'ES256', kid: 'TESTKEY123', typ: 'JWT' });
  assert.deepEqual(payload, {
    iss: '11111111-2222-3333-4444-555555555555',
    iat: 1700000000,
    exp: 1700000600,
    aud: 'appstoreconnect-v1',
  });

  const ok = crypto.verify(
    'sha256',
    Buffer.from(`${parts[0]}.${parts[1]}`),
    { key: publicKeyPem, dsaEncoding: 'ieee-p1363' },
    Buffer.from(parts[2], 'base64url'),
  );
  assert.equal(ok, true);
});

test('loadAscConfig resolves file config, env overrides, and optional/required behavior', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'asc-cfg-test-'));
  try {
    const emptyCfg = loadAscConfig({ env: { HOME: tmpRoot }, homeDir: tmpRoot });
    assert.equal(emptyCfg, null);

    assert.throws(
      () => loadAscConfig({ env: { HOME: tmpRoot }, homeDir: tmpRoot, required: true }),
      /not configured/,
    );

    const { privateKeyPem } = makeTempP8Pair();
    const p8Path = path.join(tmpRoot, 'AuthKey_TEST.p8');
    fs.writeFileSync(p8Path, privateKeyPem, { mode: 0o600 });

    const cfgDir = path.join(tmpRoot, '.config', 'opl');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(
      path.join(cfgDir, 'asc-testflight.json'),
      JSON.stringify({
        issuerId: 'issuer-from-file',
        keyId: 'FILEKEY1',
        privateKeyPath: p8Path,
        bundleId: 'com.onepersonlab.link',
        externalGroup: 'OPL Link External',
      }),
    );

    const fromFile = loadAscConfig({ env: { HOME: tmpRoot }, homeDir: tmpRoot });
    assert.equal(fromFile.keyId, 'FILEKEY1');
    assert.equal(fromFile.issuerId, 'issuer-from-file');
    assert.equal(fromFile.externalGroup, 'OPL Link External');

    const overridden = loadAscConfig({
      homeDir: tmpRoot,
      env: {
        HOME: tmpRoot,
        OPL_ASC_KEY_ID: 'ENVKEY2',
        OPL_ASC_EXTERNAL_GROUP: 'Custom Group',
      },
    });
    assert.equal(overridden.keyId, 'ENVKEY2');
    assert.equal(overridden.issuerId, 'issuer-from-file');
    assert.equal(overridden.externalGroup, 'Custom Group');

    // Verify private key text is never leaked when file is missing.
    assert.throws(
      () =>
        loadAscConfig({
          homeDir: tmpRoot,
          env: {
            HOME: tmpRoot,
            OPL_ASC_KEY_ID: 'ENVKEY2',
            OPL_ASC_ISSUER_ID: 'issuer-1',
            OPL_ASC_PRIVATE_KEY_PATH: path.join(tmpRoot, 'missing.p8'),
          },
        }),
      /private key file not found/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

function createMockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body, hasAuth: Boolean(init.headers?.Authorization) });
    const result = await handler({ method, url, body, callIndex: calls.length - 1 });
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      text: async () => (result.json === undefined ? '' : JSON.stringify(result.json)),
    };
  };
  return { fetchImpl, calls };
}

test('distributeBuildToExternalGroup polls processing, links compliance, attaches group, enables autoNotify, and submits review', async () => {
  const { privateKeyPem } = makeTempP8Pair();
  let pollCount = 0;
  let attached = false;
  let autoNotify = false;
  let externalState = 'READY_FOR_BETA_SUBMISSION';
  let reviewState = null;
  let usesNonExemptEncryption = null;

  const { fetchImpl, calls } = createMockFetch(({ method, url, body }) => {
    const parsed = new URL(url);
    const p = parsed.pathname;

    if (method === 'GET' && p === '/v1/apps') {
      return {
        status: 200,
        json: { data: [{ type: 'apps', id: 'app-1', attributes: { name: 'OPL Link', bundleId: 'com.onepersonlab.link' } }] },
      };
    }
    if (method === 'GET' && p === '/v1/apps/app-1/betaGroups') {
      return {
        status: 200,
        json: {
          data: [
            { type: 'betaGroups', id: 'grp-int', attributes: { name: 'OPL Link External', isInternalGroup: true } },
            { type: 'betaGroups', id: 'grp-ext', attributes: { name: 'OPL Link External', isInternalGroup: false } },
          ],
        },
      };
    }
    if (method === 'GET' && (p === '/v1/builds' || p === '/v1/builds/build-21')) {
      if (p === '/v1/builds') pollCount += 1;
      const processingState = pollCount >= 2 ? 'VALID' : 'PROCESSING';
      return {
        status: 200,
        json: {
          data: p === '/v1/builds'
            ? [{
                type: 'builds',
                id: 'build-21',
                attributes: { version: '21', processingState, usesNonExemptEncryption, expirationDate: '2027-03-04T00:00:00Z' },
                relationships: {
                  preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'pre-1' } },
                  buildBetaDetail: { data: { type: 'buildBetaDetails', id: 'build-21' } },
                  betaAppReviewSubmission: reviewState ? { data: { type: 'betaAppReviewSubmissions', id: 'build-21' } } : { data: null },
                  betaGroups: { data: attached ? [{ type: 'betaGroups', id: 'grp-ext' }] : [] },
                },
              }]
            : {
                type: 'builds',
                id: 'build-21',
                attributes: { version: '21', processingState, usesNonExemptEncryption, expirationDate: '2027-03-04T00:00:00Z' },
                relationships: {
                  preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'pre-1' } },
                  buildBetaDetail: { data: { type: 'buildBetaDetails', id: 'build-21' } },
                  betaAppReviewSubmission: reviewState ? { data: { type: 'betaAppReviewSubmissions', id: 'build-21' } } : { data: null },
                  betaGroups: { data: attached ? [{ type: 'betaGroups', id: 'grp-ext' }] : [] },
                },
              },
          included: [
            { type: 'preReleaseVersions', id: 'pre-1', attributes: { version: '2.0.0', platform: 'IOS' } },
            { type: 'buildBetaDetails', id: 'build-21', attributes: { autoNotifyEnabled: autoNotify, externalBuildState: externalState } },
            ...(reviewState ? [{ type: 'betaAppReviewSubmissions', id: 'build-21', attributes: { betaReviewState: reviewState } }] : []),
            ...(attached ? [{ type: 'betaGroups', id: 'grp-ext', attributes: { name: 'OPL Link External', isInternalGroup: false } }] : []),
          ],
        },
      };
    }
    if (method === 'GET' && p === '/v1/appEncryptionDeclarations') {
      return {
        status: 200,
        json: {
          data: [{ type: 'appEncryptionDeclarations', id: 'enc-1', attributes: { appEncryptionDeclarationState: 'APPROVED', exempt: true } }],
        },
      };
    }
    if (method === 'POST' && p === '/v1/appEncryptionDeclarations/enc-1/relationships/builds') {
      usesNonExemptEncryption = false;
      return { status: 204 };
    }
    if (method === 'GET' && p === '/v1/builds/build-21/betaBuildLocalizations') {
      return { status: 200, json: { data: [] } };
    }
    if (method === 'POST' && p === '/v1/betaBuildLocalizations') {
      assert.equal(body.data.attributes.locale, 'zh-Hans');
      assert.equal(body.data.attributes.whatsNew, 'Fix sync');
      return { status: 201, json: { data: { type: 'betaBuildLocalizations', id: 'loc-1', attributes: body.data.attributes } } };
    }
    if (method === 'POST' && p === '/v1/betaGroups/grp-ext/relationships/builds') {
      attached = true;
      return { status: 204 };
    }
    if (method === 'PATCH' && p === '/v1/buildBetaDetails/build-21') {
      autoNotify = body.data.attributes.autoNotifyEnabled;
      return { status: 200, json: { data: { type: 'buildBetaDetails', id: 'build-21', attributes: { autoNotifyEnabled: autoNotify } } } };
    }
    if (method === 'POST' && p === '/v1/betaAppReviewSubmissions') {
      externalState = 'WAITING_FOR_BETA_REVIEW';
      reviewState = 'WAITING_FOR_REVIEW';
      return { status: 201, json: { data: { type: 'betaAppReviewSubmissions', id: 'build-21', attributes: { betaReviewState: 'WAITING_FOR_REVIEW' } } } };
    }
    throw new Error(`Unexpected API call: ${method} ${url}`);
  });

  const client = createAscClient({
    issuerId: 'iss-1',
    keyId: 'KEY1',
    privateKeyPem,
    fetchImpl,
  });

  const summary = await distributeBuildToExternalGroup({
    client,
    shortVersion: '2.0.0',
    buildNumber: '21',
    whatsNew: 'Fix sync',
    pollIntervalMs: 1,
    sleepImpl: async () => {},
  });

  assert.equal(pollCount, 2);
  assert.equal(summary.buildNumber, '21');
  assert.equal(summary.processingState, 'VALID');
  assert.equal(summary.usesNonExemptEncryption, false);
  assert.equal(summary.attachedToExternalGroup, true);
  assert.equal(summary.autoNotifyEnabled, true);
  assert.equal(summary.externalBuildState, 'WAITING_FOR_BETA_REVIEW');
  assert.equal(summary.betaReviewState, 'WAITING_FOR_REVIEW');
  assert.deepEqual(summary.actions, [
    'linked_export_compliance',
    'updated_whats_new',
    'attached_external_group',
    'enabled_auto_notify',
    'submitted_beta_review',
  ]);
  assert.ok(calls.every((c) => c.hasAuth));
});

test('distributeBuildToExternalGroup is idempotent and statusOnly performs zero mutations', async () => {
  const { privateKeyPem } = makeTempP8Pair();
  const { fetchImpl, calls } = createMockFetch(({ method, url }) => {
    const p = new URL(url).pathname;
    if (method === 'GET' && p === '/v1/apps') {
      return { status: 200, json: { data: [{ type: 'apps', id: 'app-1', attributes: { name: 'OPL Link', bundleId: 'com.onepersonlab.link' } }] } };
    }
    if (method === 'GET' && p === '/v1/apps/app-1/betaGroups') {
      return {
        status: 200,
        json: { data: [{ type: 'betaGroups', id: 'grp-ext', attributes: { name: 'OPL Link External', isInternalGroup: false } }] },
      };
    }
    if (method === 'GET' && (p === '/v1/builds' || p === '/v1/builds/build-20')) {
      const payload = {
        type: 'builds',
        id: 'build-20',
        attributes: { version: '20', processingState: 'VALID', usesNonExemptEncryption: false },
        relationships: {
          preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'pre-1' } },
          buildBetaDetail: { data: { type: 'buildBetaDetails', id: 'build-20' } },
          betaAppReviewSubmission: { data: { type: 'betaAppReviewSubmissions', id: 'build-20' } },
          betaGroups: { data: [{ type: 'betaGroups', id: 'grp-ext' }] },
        },
      };
      return {
        status: 200,
        json: {
          data: p === '/v1/builds' ? [payload] : payload,
          included: [
            { type: 'preReleaseVersions', id: 'pre-1', attributes: { version: '2.0.0', platform: 'IOS' } },
            { type: 'buildBetaDetails', id: 'build-20', attributes: { autoNotifyEnabled: true, externalBuildState: 'IN_BETA_TESTING' } },
            { type: 'betaAppReviewSubmissions', id: 'build-20', attributes: { betaReviewState: 'APPROVED' } },
            { type: 'betaGroups', id: 'grp-ext', attributes: { name: 'OPL Link External', isInternalGroup: false } },
          ],
        },
      };
    }
    if (method === 'GET' && p === '/v1/builds/build-20/betaBuildLocalizations') {
      return {
        status: 200,
        json: { data: [{ type: 'betaBuildLocalizations', id: 'loc-1', attributes: { locale: 'zh-Hans', whatsNew: 'Same notes' } }] },
      };
    }
    throw new Error(`Unexpected mutation or API call: ${method} ${url}`);
  });

  const client = createAscClient({ issuerId: 'iss-1', keyId: 'KEY1', privateKeyPem, fetchImpl });

  const statusSummary = await distributeBuildToExternalGroup({
    client,
    shortVersion: '2.0.0',
    buildNumber: '20',
    statusOnly: true,
  });
  assert.equal(statusSummary.externalBuildState, 'IN_BETA_TESTING');
  assert.equal(statusSummary.attachedToExternalGroup, true);
  assert.ok(calls.every((c) => c.method === 'GET'));

  const idempotentSummary = await distributeBuildToExternalGroup({
    client,
    shortVersion: '2.0.0',
    buildNumber: '20',
    whatsNew: 'Same notes',
  });
  assert.deepEqual(idempotentSummary.actions, []);
  assert.ok(calls.every((c) => c.method === 'GET'));
});

test('distributeBuildToExternalGroup tolerates 409 review conflict and errors clearly on missing group or failed build', async () => {
  const { privateKeyPem } = makeTempP8Pair();
  let mode = 'conflict409';
  let conflictTriggered = false;

  const { fetchImpl } = createMockFetch(({ method, url }) => {
    const p = new URL(url).pathname;
    if (method === 'GET' && p === '/v1/apps') {
      return { status: 200, json: { data: [{ type: 'apps', id: 'app-1', attributes: { name: 'OPL Link', bundleId: 'com.onepersonlab.link' } }] } };
    }
    if (method === 'GET' && p === '/v1/apps/app-1/betaGroups') {
      if (mode === 'missingGroup') {
        return { status: 200, json: { data: [{ type: 'betaGroups', id: 'grp-int', attributes: { name: 'OPL Link External', isInternalGroup: true } }] } };
      }
      return { status: 200, json: { data: [{ type: 'betaGroups', id: 'grp-ext', attributes: { name: 'OPL Link External', isInternalGroup: false } }] } };
    }
    if (method === 'GET' && (p === '/v1/builds' || p === '/v1/builds/build-22')) {
      const processingState = mode === 'failedBuild' ? 'FAILED' : 'VALID';
      const extState = conflictTriggered ? 'WAITING_FOR_BETA_REVIEW' : 'READY_FOR_BETA_SUBMISSION';
      const payload = {
        type: 'builds',
        id: 'build-22',
        attributes: { version: '22', processingState, usesNonExemptEncryption: false },
        relationships: {
          preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'pre-1' } },
          buildBetaDetail: { data: { type: 'buildBetaDetails', id: 'build-22' } },
          betaAppReviewSubmission: conflictTriggered ? { data: { type: 'betaAppReviewSubmissions', id: 'build-22' } } : { data: null },
          betaGroups: { data: [{ type: 'betaGroups', id: 'grp-ext' }] },
        },
      };
      return {
        status: 200,
        json: {
          data: p === '/v1/builds' ? [payload] : payload,
          included: [
            { type: 'preReleaseVersions', id: 'pre-1', attributes: { version: '2.0.0', platform: 'IOS' } },
            { type: 'buildBetaDetails', id: 'build-22', attributes: { autoNotifyEnabled: true, externalBuildState: extState } },
            ...(conflictTriggered ? [{ type: 'betaAppReviewSubmissions', id: 'build-22', attributes: { betaReviewState: 'WAITING_FOR_REVIEW' } }] : []),
            { type: 'betaGroups', id: 'grp-ext', attributes: { name: 'OPL Link External', isInternalGroup: false } },
          ],
        },
      };
    }
    if (method === 'POST' && p === '/v1/betaAppReviewSubmissions') {
      conflictTriggered = true;
      return {
        status: 409,
        json: { errors: [{ code: 'STATE_ERROR', title: 'Conflict', detail: 'Already submitted.' }] },
      };
    }
    throw new Error(`Unexpected API call: ${method} ${url}`);
  });

  const client = createAscClient({ issuerId: 'iss-1', keyId: 'KEY1', privateKeyPem, fetchImpl });

  const conflictRes = await distributeBuildToExternalGroup({
    client,
    shortVersion: '2.0.0',
    buildNumber: '22',
  });
  assert.deepEqual(conflictRes.actions, ['already_submitted_beta_review']);
  assert.equal(conflictRes.externalBuildState, 'WAITING_FOR_BETA_REVIEW');

  mode = 'missingGroup';
  await assert.rejects(
    () => distributeBuildToExternalGroup({ client, shortVersion: '2.0.0', buildNumber: '22' }),
    /External TestFlight group "OPL Link External" not found/,
  );

  mode = 'failedBuild';
  await assert.rejects(
    () => distributeBuildToExternalGroup({ client, shortVersion: '2.0.0', buildNumber: '22' }),
    /failed App Store Connect processing \(FAILED\)/,
  );

  // Confirm AscApiError formats HTTP details cleanly.
  const errClient = createAscClient({
    issuerId: 'iss-1',
    keyId: 'KEY1',
    privateKeyPem,
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ errors: [{ code: 'FORBIDDEN', title: 'Forbidden', detail: 'Insufficient role.' }] }),
    }),
  });
  await assert.rejects(() => errClient.get('/v1/apps'), (err) => {
    assert.ok(err instanceof AscApiError);
    assert.equal(err.status, 403);
    assert.match(err.message, /Insufficient role/);
    return true;
  });
});

test('readArchiveVersions extracts versions from xcarchive Info.plist containing date and data fields', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'asc-plist-test-'));
  try {
    const archivePlistPath = path.join(tmpRoot, 'ArchiveInfo.plist');
    fs.writeFileSync(
      archivePlistPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>ApplicationProperties</key>
  <dict>
    <key>ApplicationPath</key>
    <string>Applications/OPL Link.app</string>
    <key>Architectures</key>
    <array><string>arm64</string></array>
    <key>CFBundleIdentifier</key>
    <string>com.onepersonlab.link</string>
    <key>CFBundleShortVersionString</key>
    <string>2.0.0</string>
    <key>CFBundleVersion</key>
    <string>21</string>
    <key>ExtraBinary</key>
    <data>AQID</data>
  </dict>
  <key>CreationDate</key>
  <date>2026-12-04T01:34:50Z</date>
</dict>
</plist>`,
    );

    assert.deepEqual(readArchiveVersions(archivePlistPath), {
      shortVersion: '2.0.0',
      buildNumber: '21',
    });
    assert.deepEqual(readArchiveVersions(archivePlistPath, { usePlutil: false }), {
      shortVersion: '2.0.0',
      buildNumber: '21',
    });

    const appPlistPath = path.join(tmpRoot, 'AppInfo.plist');
    fs.writeFileSync(
      appPlistPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleShortVersionString</key>
  <string>2.1.0</string>
  <key>CFBundleVersion</key>
  <string>42</string>
</dict>
</plist>`,
    );
    assert.deepEqual(readArchiveVersions(appPlistPath), {
      shortVersion: '2.1.0',
      buildNumber: '42',
    });
    assert.deepEqual(readArchiveVersions(appPlistPath, { usePlutil: false }), {
      shortVersion: '2.1.0',
      buildNumber: '42',
    });

    const badPlistPath = path.join(tmpRoot, 'MissingVersion.plist');
    fs.writeFileSync(badPlistPath, '<plist version="1.0"><dict><key>ArchiveVersion</key><integer>2</integer></dict></plist>');
    assert.throws(() => readArchiveVersions(badPlistPath), /Unable to read CFBundleShortVersionString/);
    assert.throws(() => readArchiveVersions(badPlistPath, { usePlutil: false }), /Unable to read CFBundleShortVersionString/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('distributeBuildToExternalGroup syncs manual internal groups and supports --latest', async () => {
  const { privateKeyPem } = makeTempP8Pair();
  const attachedGroups = new Set();

  const { fetchImpl, calls } = createMockFetch(({ method, url }) => {
    const p = new URL(url).pathname;
    if (method === 'GET' && p === '/v1/apps') {
      return { status: 200, json: { data: [{ type: 'apps', id: 'app-1', attributes: { name: 'OPL Link', bundleId: 'com.onepersonlab.link' } }] } };
    }
    if (method === 'GET' && p === '/v1/apps/app-1/betaGroups') {
      return {
        status: 200,
        json: {
          data: [
            { type: 'betaGroups', id: 'grp-int-manual', attributes: { name: 'OPL Link Internal', isInternalGroup: true, hasAccessToAllBuilds: false } },
            { type: 'betaGroups', id: 'grp-int-auto', attributes: { name: 'Auto Internal', isInternalGroup: true, hasAccessToAllBuilds: true } },
            {
              type: 'betaGroups',
              id: 'grp-ext',
              attributes: {
                name: 'OPL Link External',
                isInternalGroup: false,
                publicLinkEnabled: true,
                publicLinkLimitEnabled: false,
                publicLink: 'https://testflight.apple.com/join/TESTLINK',
              },
            },
          ],
        },
      };
    }
    if (method === 'GET' && (p === '/v1/builds' || p === '/v1/builds/build-25')) {
      const payload = {
        type: 'builds',
        id: 'build-25',
        attributes: { version: '25', processingState: 'VALID', expired: false, usesNonExemptEncryption: false },
        relationships: {
          preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'pre-1' } },
          buildBetaDetail: { data: { type: 'buildBetaDetails', id: 'build-25' } },
          betaAppReviewSubmission: { data: { type: 'betaAppReviewSubmissions', id: 'build-25' } },
          betaGroups: { data: [...attachedGroups].map((id) => ({ type: 'betaGroups', id })) },
        },
      };
      return {
        status: 200,
        json: {
          data: p === '/v1/builds' ? [payload] : payload,
          included: [
            { type: 'preReleaseVersions', id: 'pre-1', attributes: { version: '2.0.0', platform: 'IOS' } },
            {
              type: 'buildBetaDetails',
              id: 'build-25',
              attributes: { autoNotifyEnabled: true, internalBuildState: 'IN_BETA_TESTING', externalBuildState: 'IN_BETA_TESTING' },
            },
            { type: 'betaAppReviewSubmissions', id: 'build-25', attributes: { betaReviewState: 'APPROVED' } },
            ...[...attachedGroups].map((id) => ({ type: 'betaGroups', id, attributes: { name: id } })),
          ],
        },
      };
    }
    if (method === 'POST' && p === '/v1/betaGroups/grp-int-manual/relationships/builds') {
      attachedGroups.add('grp-int-manual');
      return { status: 204 };
    }
    if (method === 'POST' && p === '/v1/betaGroups/grp-ext/relationships/builds') {
      attachedGroups.add('grp-ext');
      return { status: 204 };
    }
    throw new Error(`Unexpected API call: ${method} ${url}`);
  });

  const client = createAscClient({ issuerId: 'iss-1', keyId: 'KEY1', privateKeyPem, fetchImpl });
  const summary = await distributeBuildToExternalGroup({ client, latest: true });

  assert.equal(summary.buildNumber, '25');
  assert.equal(summary.attachedToExternalGroup, true);
  assert.equal(summary.publicLinkEnabled, true);
  assert.equal(summary.publicLink, 'https://testflight.apple.com/join/TESTLINK');
  assert.deepEqual(summary.actions, ['attached_internal_group', 'attached_external_group']);
  assert.deepEqual(summary.internalGroups, [
    { id: 'grp-int-manual', name: 'OPL Link Internal', hasAccessToAllBuilds: false, attached: true },
    { id: 'grp-int-auto', name: 'Auto Internal', hasAccessToAllBuilds: true, attached: true },
  ]);
  assert.equal(
    calls.some((c) => c.method === 'POST' && c.url.includes('grp-int-auto')),
    false,
    'automatic internal groups should never receive manual build attach POSTs',
  );
});

test('configureExternalPublicLink supports status, max enable, capped limit, disable, and idempotency', async () => {
  const { privateKeyPem } = makeTempP8Pair();
  let groupAttrs = {
    name: 'OPL Link External',
    isInternalGroup: false,
    publicLinkEnabled: false,
    publicLinkLimitEnabled: false,
    publicLinkLimit: null,
    publicLink: null,
  };

  const { fetchImpl, calls } = createMockFetch(({ method, url, body }) => {
    const p = new URL(url).pathname;
    if (method === 'GET' && p === '/v1/apps') {
      return { status: 200, json: { data: [{ type: 'apps', id: 'app-1', attributes: { name: 'OPL Link', bundleId: 'com.onepersonlab.link' } }] } };
    }
    if (method === 'GET' && p === '/v1/apps/app-1/betaGroups') {
      return { status: 200, json: { data: [{ type: 'betaGroups', id: 'grp-ext', attributes: { ...groupAttrs } }] } };
    }
    if (method === 'PATCH' && p === '/v1/betaGroups/grp-ext') {
      const next = body.data.attributes;
      groupAttrs = {
        ...groupAttrs,
        ...next,
        publicLinkLimit: next.publicLinkLimitEnabled ? next.publicLinkLimit : null,
        publicLink: next.publicLinkEnabled ? 'https://testflight.apple.com/join/ABC12345' : null,
      };
      return { status: 200, json: { data: { type: 'betaGroups', id: 'grp-ext', attributes: { ...groupAttrs } } } };
    }
    throw new Error(`Unexpected API call: ${method} ${url}`);
  });

  const client = createAscClient({ issuerId: 'iss-1', keyId: 'KEY1', privateKeyPem, fetchImpl });

  const initial = await configureExternalPublicLink({ client, statusOnly: true });
  assert.equal(initial.publicLinkEnabled, false);
  assert.deepEqual(initial.actions, []);

  const enabledMax = await configureExternalPublicLink({ client, enabled: true });
  assert.equal(enabledMax.publicLinkEnabled, true);
  assert.equal(enabledMax.publicLinkLimitEnabled, false);
  assert.equal(enabledMax.publicLink, 'https://testflight.apple.com/join/ABC12345');
  assert.deepEqual(enabledMax.actions, ['enabled_public_link']);

  const callCountAfterEnable = calls.length;
  const idempotent = await configureExternalPublicLink({ client, enabled: true, limit: 'max' });
  assert.deepEqual(idempotent.actions, []);
  assert.equal(calls.length, callCountAfterEnable + 2); // only GET /apps and GET /betaGroups

  const capped = await configureExternalPublicLink({ client, enabled: true, limit: 500 });
  assert.equal(capped.publicLinkLimitEnabled, true);
  assert.equal(capped.publicLinkLimit, 500);
  assert.deepEqual(capped.actions, ['updated_public_link']);

  const disabled = await configureExternalPublicLink({ client, enabled: false });
  assert.equal(disabled.publicLinkEnabled, false);
  assert.deepEqual(disabled.actions, ['disabled_public_link']);

  await assert.rejects(
    () => configureExternalPublicLink({ client, enabled: true, limit: 20000 }),
    /Invalid publicLinkLimit/,
  );
});
