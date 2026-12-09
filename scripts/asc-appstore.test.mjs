import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  attachBuildToVersion,
  loadSubmissionMetadata,
  readAppStoreStatus,
  syncAppStoreMetadata,
  uploadScreenshotsToSet,
} from './asc-appstore.mjs';
import { AscApiError } from './asc-testflight.mjs';

function makeMockClient(routes) {
  const calls = [];
  const handle = async (method, apiPath, body) => {
    calls.push({ method, apiPath, body });
    for (const route of routes) {
      if (route.method !== method) continue;
      if (typeof route.match === 'string' ? apiPath === route.match : route.match.test(apiPath)) {
        return route.handle(apiPath, body);
      }
    }
    throw new Error(`Unexpected request: ${method} ${apiPath}`);
  };
  return {
    calls,
    get: (p) => handle('GET', p),
    post: (p, b) => handle('POST', p, b),
    patch: (p, b) => handle('PATCH', p, b),
    request: (m, p, b) => handle(m, p, b),
  };
}

test('loadSubmissionMetadata parses docs/app-store-submission.md within ASC limits', () => {
  const meta = loadSubmissionMetadata();
  assert.equal(meta.appName, 'OPL Link');
  assert.ok(meta.subtitle.length > 0 && meta.subtitle.length <= 30);
  assert.ok(meta.keywords.length > 0 && meta.keywords.length <= 100);
  assert.ok(meta.privacyPolicyUrl.startsWith('https://'));
  assert.ok(meta.supportUrl.startsWith('https://'));
  assert.ok(meta.reviewNotes.includes('HealthKit'));
});

test('syncAppStoreMetadata sets categories, global availability including France, version 2.0.0, and copies review contact', async () => {
  const calls = [];
  const client = makeMockClient([
    {
      method: 'GET',
      match: '/v1/apps?filter[bundleId]=com.onepersonlab.link&limit=5',
      handle: () => ({ data: [{ id: 'app-link', attributes: { bundleId: 'com.onepersonlab.link', contentRightsDeclaration: null } }] }),
    },
    {
      method: 'GET',
      match: '/v1/apps?filter[bundleId]=cn.gaofeng.oplfleetcockpit&limit=5',
      handle: () => ({ data: [{ id: 'app-cockpit' }] }),
    },
    {
      method: 'PATCH',
      match: '/v1/apps/app-link',
      handle: (_p, b) => {
        calls.push(['contentRights', b.data.attributes.contentRightsDeclaration]);
        return {};
      },
    },
    {
      method: 'GET',
      match: /^\/v1\/apps\/app-link\/appInfos/,
      handle: () => ({
        data: [{ id: 'info-1', attributes: { appStoreState: 'PREPARE_FOR_SUBMISSION' }, relationships: { ageRatingDeclaration: { data: { id: 'info-1' } }, appInfoLocalizations: { data: [{ id: 'iloc-1' }] } } }],
        included: [
          { type: 'appInfoLocalizations', id: 'iloc-1', attributes: { locale: 'zh-Hans', name: 'OPL Link', subtitle: null, privacyPolicyUrl: null } },
          { type: 'ageRatingDeclarations', id: 'info-1', attributes: { violenceRealistic: null } },
        ],
      }),
    },
    {
      method: 'PATCH',
      match: '/v1/appInfos/info-1',
      handle: (_p, b) => {
        calls.push(['categories', b.data.relationships.primaryCategory.data.id, b.data.relationships.secondaryCategory.data.id]);
        return {};
      },
    },
    {
      method: 'PATCH',
      match: '/v1/appInfoLocalizations/iloc-1',
      handle: (_p, b) => {
        calls.push(['infoLoc', b.data.attributes.subtitle]);
        return {};
      },
    },
    {
      method: 'PATCH',
      match: '/v1/ageRatingDeclarations/info-1',
      handle: (_p, b) => {
        calls.push(['ageRating', b.data.attributes.violenceRealistic]);
        return {};
      },
    },
    {
      method: 'GET',
      match: '/v2/appAvailabilities/app-link',
      handle: () => {
        throw new AscApiError('Not found', { status: 404, method: 'GET', path: '/v2/appAvailabilities/app-link' });
      },
    },
    {
      method: 'GET',
      match: '/v1/territories?limit=200',
      handle: () => ({ data: [{ id: 'USA' }, { id: 'CHN' }, { id: 'FRA' }] }),
    },
    {
      method: 'POST',
      match: '/v2/appAvailabilities',
      handle: (_p, b) => {
        const fra = b.included.find((i) => i.relationships.territory.data.id === 'FRA');
        const usa = b.included.find((i) => i.relationships.territory.data.id === 'USA');
        calls.push(['avail', usa.attributes.available, fra.attributes.available]);
        return { data: { id: 'app-link' } };
      },
    },
    {
      method: 'GET',
      match: /^\/v1\/apps\/app-link\/appStoreVersions/,
      handle: () => ({
        data: [{ id: 'ver-1', attributes: { versionString: '1.0', appStoreState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS' }, relationships: { appStoreVersionLocalizations: { data: [{ id: 'vloc-1' }] } } }],
        included: [{ type: 'appStoreVersionLocalizations', id: 'vloc-1', attributes: { locale: 'zh-Hans' } }],
      }),
    },
    {
      method: 'PATCH',
      match: '/v1/appStoreVersions/ver-1',
      handle: (_p, b) => {
        calls.push(['version', b.data.attributes.versionString]);
        return {};
      },
    },
    {
      method: 'PATCH',
      match: '/v1/appStoreVersionLocalizations/vloc-1',
      handle: (_p, b) => {
        calls.push(['verLoc', Boolean(b.data.attributes.description)]);
        return {};
      },
    },
    {
      method: 'GET',
      match: /^\/v1\/apps\/app-cockpit\/appStoreVersions/,
      handle: () => ({
        data: [],
        included: [{ type: 'appStoreReviewDetails', id: 'rev-c', attributes: { contactFirstName: 'F', contactLastName: 'G', contactEmail: 'a@b.c', contactPhone: '+1000' } }],
      }),
    },
    {
      method: 'POST',
      match: '/v1/appStoreReviewDetails',
      handle: (_p, b) => {
        calls.push(['review', b.data.attributes.demoAccountRequired, b.data.attributes.contactEmail]);
        return {};
      },
    },
  ]);

  const result = await syncAppStoreMetadata({
    client,
    bundleId: 'com.onepersonlab.link',
    metadata: loadSubmissionMetadata(),
  });
  assert.equal(result.versionString, '2.0.0');
  assert.deepEqual(calls.find((c) => c[0] === 'avail'), ['avail', true, true]);
  assert.deepEqual(calls.find((c) => c[0] === 'categories'), ['categories', 'PRODUCTIVITY', 'DEVELOPER_TOOLS']);
  assert.deepEqual(calls.find((c) => c[0] === 'review'), ['review', false, 'a@b.c']);
});

test('attachBuildToVersion polls until VALID and binds build', async () => {
  let poll = 0;
  let boundId = '';
  const client = makeMockClient([
    {
      method: 'GET',
      match: '/v1/apps?filter[bundleId]=com.onepersonlab.link&limit=5',
      handle: () => ({ data: [{ id: 'app-link' }] }),
    },
    {
      method: 'GET',
      match: /^\/v1\/apps\/app-link\/appStoreVersions/,
      handle: () => ({ data: [{ id: 'ver-2', attributes: { versionString: '2.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS' } }], included: [] }),
    },
    {
      method: 'GET',
      match: /^\/v1\/builds\?/,
      handle: () => {
        poll += 1;
        return { data: [{ id: 'bld-23', attributes: { version: '23', processingState: poll < 2 ? 'PROCESSING' : 'VALID', usesNonExemptEncryption: false } }] };
      },
    },
    {
      method: 'PATCH',
      match: '/v1/appStoreVersions/ver-2/relationships/build',
      handle: (_p, b) => {
        boundId = b.data.id;
        return {};
      },
    },
  ]);
  const res = await attachBuildToVersion({
    client,
    bundleId: 'com.onepersonlab.link',
    shortVersion: '2.0.0',
    buildNumber: '23',
    pollIntervalMs: 1,
    sleepImpl: async () => {},
  });
  assert.equal(poll, 2);
  assert.equal(boundId, 'bld-23');
  assert.equal(res.attached, true);
});

test('uploadScreenshotsToSet reserves, uploads chunks with MD5 checksum, and polls completion', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asc-shots-'));
  const sampleBytes = Buffer.from('fake-png-bytes');
  const expectedMd5 = crypto.createHash('md5').update(sampleBytes).digest('hex');
  fs.writeFileSync(path.join(dir, '01-home.png'), sampleBytes);

  let committedMd5 = '';
  const client = makeMockClient([
    {
      method: 'GET',
      match: '/v1/apps?filter[bundleId]=com.onepersonlab.link&limit=5',
      handle: () => ({ data: [{ id: 'app-link' }] }),
    },
    {
      method: 'GET',
      match: /^\/v1\/apps\/app-link\/appStoreVersions/,
      handle: () => ({
        data: [{ id: 'ver-2', attributes: { versionString: '2.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS' }, relationships: { appStoreVersionLocalizations: { data: [{ id: 'vloc-1' }] } } }],
        included: [{ type: 'appStoreVersionLocalizations', id: 'vloc-1', attributes: { locale: 'zh-Hans' } }],
      }),
    },
    {
      method: 'GET',
      match: /^\/v1\/appStoreVersionLocalizations\/vloc-1\/appScreenshotSets/,
      handle: () => ({ data: [] }),
    },
    {
      method: 'POST',
      match: '/v1/appScreenshotSets',
      handle: () => ({ data: { id: 'set-67', attributes: { screenshotDisplayType: 'APP_IPHONE_67' } } }),
    },
    {
      method: 'POST',
      match: '/v1/appScreenshots',
      handle: () => ({
        data: {
          id: 'shot-1',
          attributes: {
            uploadOperations: [{ method: 'PUT', url: 'https://upload.example/1', offset: 0, length: sampleBytes.length, requestHeaders: [{ name: 'Content-Type', value: 'image/png' }] }],
          },
        },
      }),
    },
    {
      method: 'PATCH',
      match: '/v1/appScreenshots/shot-1',
      handle: (_p, b) => {
        committedMd5 = b.data.attributes.sourceFileChecksum;
        return {};
      },
    },
    {
      method: 'GET',
      match: '/v1/appScreenshots/shot-1',
      handle: () => ({ data: { id: 'shot-1', attributes: { assetDeliveryState: { state: 'COMPLETE' } } } }),
    },
  ]);

  try {
    const res = await uploadScreenshotsToSet({
      client,
      bundleId: 'com.onepersonlab.link',
      displayType: 'APP_IPHONE_67',
      dir,
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://upload.example/1');
        assert.equal(init.method, 'PUT');
        assert.equal(Buffer.compare(Buffer.from(init.body), sampleBytes), 0);
        return { ok: true, status: 200 };
      },
      sleepImpl: async () => {},
    });
    assert.equal(committedMd5, expectedMd5);
    assert.equal(res.uploaded.length, 1);
    assert.equal(res.uploaded[0].state, 'COMPLETE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readAppStoreStatus reports redacted readiness without leaking contact PII', async () => {
  const client = makeMockClient([
    {
      method: 'GET',
      match: '/v1/apps?filter[bundleId]=com.onepersonlab.link&limit=5',
      handle: () => ({ data: [{ id: 'app-link', attributes: { name: 'OPL Link', bundleId: 'com.onepersonlab.link', contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT' } }] }),
    },
    {
      method: 'GET',
      match: /^\/v1\/apps\/app-link\/appInfos/,
      handle: () => ({
        data: [{ id: 'info-1', attributes: { appStoreState: 'PREPARE_FOR_SUBMISSION' }, relationships: { primaryCategory: { data: { id: 'PRODUCTIVITY' } }, secondaryCategory: { data: { id: 'DEVELOPER_TOOLS' } }, ageRatingDeclaration: { data: { id: 'info-1' } }, appInfoLocalizations: { data: [{ id: 'iloc-1' }] } } }],
        included: [
          { type: 'appInfoLocalizations', id: 'iloc-1', attributes: { locale: 'zh-Hans', subtitle: '安全连接', privacyPolicyUrl: 'https://example.com/p' } },
          { type: 'ageRatingDeclarations', id: 'info-1', attributes: { violenceRealistic: 'NONE' } },
        ],
      }),
    },
    {
      method: 'GET',
      match: /^\/v1\/apps\/app-link\/appStoreVersions/,
      handle: () => ({
        data: [{ id: 'ver-2', attributes: { versionString: '2.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS', releaseType: 'AFTER_APPROVAL', copyright: '2026 Feng Gao' }, relationships: { appStoreVersionLocalizations: { data: [{ id: 'vloc-1' }] }, appStoreReviewDetail: { data: { id: 'rev-1' } }, build: { data: { id: 'bld-23' } } } }],
        included: [
          { type: 'appStoreVersionLocalizations', id: 'vloc-1', attributes: { locale: 'zh-Hans', description: 'desc', keywords: 'kw', promotionalText: 'promo', supportUrl: 'https://example.com/s', marketingUrl: 'https://remote.medopl.com' } },
          { type: 'appStoreReviewDetails', id: 'rev-1', attributes: { contactEmail: 'secret@example.com', contactPhone: '+861380000', demoAccountRequired: false, notes: 'Demo Mode' } },
          { type: 'builds', id: 'bld-23', attributes: { version: '23', processingState: 'VALID' } },
        ],
      }),
    },
    {
      method: 'GET',
      match: /^\/v1\/appStoreVersionLocalizations\/vloc-1\/appScreenshotSets/,
      handle: () => ({ data: [] }),
    },
    {
      method: 'GET',
      match: '/v2/appAvailabilities/app-link',
      handle: () => ({ data: { attributes: { availableInNewTerritories: true } } }),
    },
    {
      method: 'GET',
      match: '/v2/appAvailabilities/app-link/territoryAvailabilities?limit=200',
      handle: () => ({ data: [{ id: '1', attributes: { available: false }, relationships: { territory: { data: { id: 'FRA' } } } }] }),
    },
  ]);

  const status = await readAppStoreStatus({ client, bundleId: 'com.onepersonlab.link' });
  const json = JSON.stringify(status);
  assert.equal(status.reviewDetailConfigured, true);
  assert.deepEqual(status.availability.excludedTerritories, ['FRA']);
  assert.equal(json.includes('secret@example.com'), false);
  assert.equal(json.includes('+861380000'), false);
});
