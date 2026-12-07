#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AscApiError,
  createAscClient,
  DEFAULT_LOCALE,
  loadAscConfig,
} from './asc-testflight.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SUBMISSION_DOC = path.join(ROOT_DIR, 'docs', 'app-store-submission.md');
const DEFAULT_EXCLUDED_TERRITORIES = ['FRA'];
const EDITABLE_VERSION_STATES = new Set([
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'WAITING_FOR_REVIEW',
  'INVALID_BINARY',
]);

const DEFAULT_AGE_RATING_ATTRIBUTES = {
  advertising: false,
  alcoholTobaccoOrDrugUseOrReferences: 'NONE',
  contests: 'NONE',
  datingAndRelationships: false,
  gambling: false,
  gamblingSimulated: 'NONE',
  gunsOrOtherWeapons: 'NONE',
  healthOrWellnessTopics: false,
  lootBox: false,
  medicalOrTreatmentInformation: 'NONE',
  messagingAndChat: false,
  parentalControls: false,
  profanityOrCrudeHumor: 'NONE',
  ageAssurance: false,
  sexualContentGraphicAndNudity: 'NONE',
  sexualContentOrNudity: 'NONE',
  sharedLocation: false,
  socialMedia: false,
  socialMediaAgeRestricted: false,
  horrorOrFearThemes: 'NONE',
  matureOrSuggestiveThemes: 'NONE',
  unrestrictedWebAccess: false,
  userGeneratedContent: false,
  violenceCartoonOrFantasy: 'NONE',
  violenceRealisticProlongedGraphicOrSadistic: 'NONE',
  violenceRealistic: 'NONE',
  ageRatingOverride: 'NONE',
  ageRatingOverrideV2: 'NONE',
  koreaAgeRatingOverride: 'NONE',
};

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractBacktickValue(markdown, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^-\\s*${escaped}:\\s*\\x60([^\\x60]+)\\x60`, 'm').exec(markdown);
  return match ? match[1].trim() : '';
}

function extractBlockquoteSection(markdown, anchorPattern) {
  const anchor = new RegExp(anchorPattern, 'm').exec(markdown);
  if (!anchor) return '';
  const tail = markdown.slice(anchor.index + anchor[0].length);
  const lines = tail.split(/\r?\n/);
  const quoteLines = [];
  let started = false;
  for (const line of lines) {
    if (!started) {
      if (!line.trim()) continue;
      if (line.startsWith('>')) {
        started = true;
        quoteLines.push(line.replace(/^>\s?/, ''));
      } else {
        break;
      }
    } else if (line.startsWith('>')) {
      quoteLines.push(line.replace(/^>\s?/, ''));
    } else {
      break;
    }
  }
  return quoteLines.join('\n').trim();
}

/**
 * Parse editable App Store listing copy, public URLs, and review notes from
 * docs/app-store-submission.md so documentation remains the single source of truth.
 */
export function loadSubmissionMetadata(docPath = DEFAULT_SUBMISSION_DOC) {
  const markdown = fs.readFileSync(docPath, 'utf8');
  const appName = extractBacktickValue(markdown, 'App name') || 'OPL Link';
  const primaryCategory = /\(([A-Z_]+)\)/.exec(extractBacktickValue(markdown, 'Primary category'))?.[1] || 'PRODUCTIVITY';
  const secondaryCategory = /\(([A-Z_]+)\)/.exec(extractBacktickValue(markdown, 'Secondary category'))?.[1] || 'DEVELOPER_TOOLS';
  const copyright = extractBacktickValue(markdown, 'Copyright') || '2026 Feng Gao';
  const privacyPolicyUrl = extractBacktickValue(markdown, 'Privacy Policy URL');
  const supportUrl = extractBacktickValue(markdown, 'Support URL');
  const marketingUrl = extractBacktickValue(markdown, 'Marketing URL');
  const subtitle = extractBlockquoteSection(markdown, '^Subtitle.*:');
  const promotionalText = extractBlockquoteSection(markdown, '^Promotional text:');
  const description = extractBlockquoteSection(markdown, '^Description:');
  const reviewNotes = extractBlockquoteSection(markdown, '^## App Review Notes');

  const kwMatch = /^Keywords[^:]*:\s*\n+\s*`([^`]+)`/m.exec(markdown);
  const keywords = kwMatch ? kwMatch[1].trim() : '';

  const required = {
    appName,
    subtitle,
    promotionalText,
    description,
    keywords,
    privacyPolicyUrl,
    supportUrl,
    marketingUrl,
    copyright,
    reviewNotes,
  };
  for (const [key, val] of Object.entries(required)) {
    if (!val) throw new Error(`Missing required submission metadata "${key}" in ${docPath}`);
  }
  if (subtitle.length > 30) {
    throw new Error(`Subtitle exceeds 30 characters (${subtitle.length}): ${subtitle}`);
  }
  if (keywords.length > 100) {
    throw new Error(`Keywords exceed 100 characters (${keywords.length}): ${keywords}`);
  }

  return {
    ...required,
    primaryCategory,
    secondaryCategory,
  };
}

async function fetchPaginated(client, initialPath) {
  const items = [];
  const included = [];
  let nextPath = initialPath;
  while (nextPath) {
    const resp = await client.get(nextPath);
    if (Array.isArray(resp?.data)) items.push(...resp.data);
    if (Array.isArray(resp?.included)) included.push(...resp.included);
    nextPath = resp?.links?.next ?? '';
  }
  return { data: items, included };
}

async function fetchAppRecord(client, bundleId) {
  const resp = await client.get(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=5`);
  const app = (resp?.data ?? [])[0];
  if (!app) {
    throw new Error(`App not found in App Store Connect for bundleId "${bundleId}".`);
  }
  return app;
}

function selectEditableVersion(versions, targetVersion) {
  const list = Array.isArray(versions) ? versions : [];
  const iosVersions = list.filter((v) => !v?.attributes?.platform || v.attributes.platform === 'IOS');
  const editable = iosVersions.filter((v) => EDITABLE_VERSION_STATES.has(v?.attributes?.appStoreState));
  return (
    editable.find((v) => v?.attributes?.versionString === targetVersion) ??
    editable[0] ??
    iosVersions.find((v) => v?.attributes?.versionString === targetVersion) ??
    iosVersions[0] ??
    null
  );
}

async function fetchEditableVersionParts(client, appId, targetVersion) {
  const resp = await client.get(
    `/v1/apps/${encodeURIComponent(appId)}/appStoreVersions?limit=20&include=appStoreVersionLocalizations,appStoreReviewDetail,build`,
  );
  const version = selectEditableVersion(resp?.data ?? [], targetVersion);
  if (!version) {
    throw new Error(`No editable iOS appStoreVersion found for app ${appId}.`);
  }
  const included = Array.isArray(resp?.included) ? resp.included : [];
  const locIds = new Set((version.relationships?.appStoreVersionLocalizations?.data ?? []).map((d) => d.id));
  const localizations = included.filter((i) => i.type === 'appStoreVersionLocalizations' && locIds.has(i.id));
  const reviewId = version.relationships?.appStoreReviewDetail?.data?.id ?? null;
  const reviewDetail = reviewId ? included.find((i) => i.type === 'appStoreReviewDetails' && i.id === reviewId) ?? null : null;
  const buildId = version.relationships?.build?.data?.id ?? null;
  const attachedBuild = buildId ? included.find((i) => i.type === 'builds' && i.id === buildId) ?? null : null;
  return { version, localizations, reviewDetail, attachedBuild };
}

async function fetchAppInfoParts(client, appId) {
  const resp = await client.get(
    `/v1/apps/${encodeURIComponent(appId)}/appInfos?limit=10&include=appInfoLocalizations,ageRatingDeclaration,primaryCategory,secondaryCategory`,
  );
  const infos = resp?.data ?? [];
  const appInfo =
    infos.find((i) => EDITABLE_VERSION_STATES.has(i?.attributes?.appStoreState) || i?.attributes?.state === 'PREPARE_FOR_SUBMISSION') ??
    infos[0];
  if (!appInfo) throw new Error(`No appInfo found for app ${appId}.`);
  const included = resp?.included ?? [];
  const locIds = new Set((appInfo.relationships?.appInfoLocalizations?.data ?? []).map((d) => d.id));
  const localizations = included.filter((i) => i.type === 'appInfoLocalizations' && locIds.has(i.id));
  const ageId = appInfo.relationships?.ageRatingDeclaration?.data?.id ?? appInfo.id;
  const ageRatingDeclaration = included.find((i) => i.type === 'ageRatingDeclarations' && i.id === ageId) ?? null;
  return { appInfo, localizations, ageRatingDeclaration };
}

async function ensureTerritoryAvailability(client, appId, excludedTerritories = DEFAULT_EXCLUDED_TERRITORIES) {
  const excludedSet = new Set(excludedTerritories.map((t) => String(t).toUpperCase()));
  let existing = null;
  try {
    existing = await client.get(`/v2/appAvailabilities/${encodeURIComponent(appId)}`);
  } catch (error) {
    if (!(error instanceof AscApiError && error.status === 404)) throw error;
  }

  if (!existing?.data) {
    const { data: territories } = await fetchPaginated(client, '/v1/territories?limit=200');
    const territoryRefs = [];
    const included = [];
    for (const territory of territories) {
      const code = territory.id;
      const localId = `\${${code}}`;
      territoryRefs.push({ type: 'territoryAvailabilities', id: localId });
      included.push({
        type: 'territoryAvailabilities',
        id: localId,
        attributes: {
          available: !excludedSet.has(code),
        },
        relationships: {
          territory: {
            data: { type: 'territories', id: code },
          },
        },
      });
    }
    await client.post('/v2/appAvailabilities', {
      data: {
        type: 'appAvailabilities',
        attributes: { availableInNewTerritories: true },
        relationships: {
          app: { data: { type: 'apps', id: appId } },
          territoryAvailabilities: { data: territoryRefs },
        },
      },
      included,
    });
    return { action: 'created_availability', totalTerritories: territories.length, excluded: [...excludedSet] };
  }

  const { data: currentTerritories } = await fetchPaginated(
    client,
    `/v2/appAvailabilities/${encodeURIComponent(appId)}/territoryAvailabilities?limit=200`,
  );
  let updated = 0;
  for (const item of currentTerritories) {
    const code = item.relationships?.territory?.data?.id ?? decodeTerritoryCode(item.id);
    if (!code) continue;
    const expected = !excludedSet.has(code);
    if (item.attributes?.available !== expected) {
      await client.patch(`/v1/territoryAvailabilities/${encodeURIComponent(item.id)}`, {
        data: {
          type: 'territoryAvailabilities',
          id: item.id,
          attributes: { available: expected },
        },
      });
      updated += 1;
    }
  }
  return {
    action: updated > 0 ? 'updated_availability' : 'availability_unchanged',
    totalTerritories: currentTerritories.length,
    updated,
    excluded: [...excludedSet],
  };
}

function decodeTerritoryCode(encodedId) {
  try {
    const parsed = JSON.parse(Buffer.from(String(encodedId), 'base64url').toString('utf8'));
    return parsed?.t ?? null;
  } catch {
    return null;
  }
}

async function resolveContactDetails(client, existingReview, sourceBundleId) {
  const existingAttr = existingReview?.attributes ?? {};
  if (
    existingAttr.contactFirstName &&
    existingAttr.contactLastName &&
    existingAttr.contactEmail &&
    existingAttr.contactPhone
  ) {
    return {
      contactFirstName: existingAttr.contactFirstName,
      contactLastName: existingAttr.contactLastName,
      contactEmail: existingAttr.contactEmail,
      contactPhone: existingAttr.contactPhone,
    };
  }
  if (!sourceBundleId) return null;
  const sourceApp = await fetchAppRecord(client, sourceBundleId);
  const versions = await client.get(
    `/v1/apps/${encodeURIComponent(sourceApp.id)}/appStoreVersions?limit=5&include=appStoreReviewDetail`,
  );
  const details = (versions?.included ?? []).filter((i) => i.type === 'appStoreReviewDetails');
  const candidate = details.find(
    (d) =>
      d.attributes?.contactFirstName &&
      d.attributes?.contactLastName &&
      d.attributes?.contactEmail &&
      d.attributes?.contactPhone,
  );
  if (!candidate) return null;
  return {
    contactFirstName: candidate.attributes.contactFirstName,
    contactLastName: candidate.attributes.contactLastName,
    contactEmail: candidate.attributes.contactEmail,
    contactPhone: candidate.attributes.contactPhone,
  };
}

/**
 * Synchronize App Store Connect app metadata, categories, age rating,
 * non-France territory availability, localization copy, and review details.
 */
export async function syncAppStoreMetadata({
  client,
  bundleId,
  shortVersion = '2.0.0',
  locale = DEFAULT_LOCALE,
  metadata = loadSubmissionMetadata(),
  excludedTerritories = DEFAULT_EXCLUDED_TERRITORIES,
  contactFromBundleId = 'cn.gaofeng.oplfleetcockpit',
}) {
  if (!client) throw new Error('ASC client is required.');
  const app = await fetchAppRecord(client, bundleId);
  const actions = [];

  if (app.attributes?.contentRightsDeclaration !== 'DOES_NOT_USE_THIRD_PARTY_CONTENT') {
    await client.patch(`/v1/apps/${encodeURIComponent(app.id)}`, {
      data: {
        type: 'apps',
        id: app.id,
        attributes: { contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT' },
      },
    });
    actions.push('updated_content_rights');
  }

  const { appInfo, localizations: infoLocs, ageRatingDeclaration } = await fetchAppInfoParts(client, app.id);
  const curPrimary = appInfo.relationships?.primaryCategory?.data?.id ?? null;
  const curSecondary = appInfo.relationships?.secondaryCategory?.data?.id ?? null;
  if (curPrimary !== metadata.primaryCategory || curSecondary !== metadata.secondaryCategory) {
    await client.patch(`/v1/appInfos/${encodeURIComponent(appInfo.id)}`, {
      data: {
        type: 'appInfos',
        id: appInfo.id,
        relationships: {
          primaryCategory: { data: { type: 'appCategories', id: metadata.primaryCategory } },
          secondaryCategory: { data: { type: 'appCategories', id: metadata.secondaryCategory } },
        },
      },
    });
    actions.push('updated_categories');
  }

  const infoLoc = infoLocs.find((l) => l.attributes?.locale === locale);
  if (infoLoc) {
    const attr = infoLoc.attributes ?? {};
    if (
      attr.name !== metadata.appName ||
      attr.subtitle !== metadata.subtitle ||
      attr.privacyPolicyUrl !== metadata.privacyPolicyUrl
    ) {
      await client.patch(`/v1/appInfoLocalizations/${encodeURIComponent(infoLoc.id)}`, {
        data: {
          type: 'appInfoLocalizations',
          id: infoLoc.id,
          attributes: {
            name: metadata.appName,
            subtitle: metadata.subtitle,
            privacyPolicyUrl: metadata.privacyPolicyUrl,
          },
        },
      });
      actions.push('updated_app_info_localization');
    }
  } else {
    await client.post('/v1/appInfoLocalizations', {
      data: {
        type: 'appInfoLocalizations',
        attributes: {
          locale,
          name: metadata.appName,
          subtitle: metadata.subtitle,
          privacyPolicyUrl: metadata.privacyPolicyUrl,
        },
        relationships: {
          appInfo: { data: { type: 'appInfos', id: appInfo.id } },
        },
      },
    });
    actions.push('created_app_info_localization');
  }

  if (ageRatingDeclaration) {
    const curAge = ageRatingDeclaration.attributes ?? {};
    const patchAge = {};
    for (const [key, expected] of Object.entries(DEFAULT_AGE_RATING_ATTRIBUTES)) {
      if (curAge[key] !== expected) patchAge[key] = expected;
    }
    if (Object.keys(patchAge).length > 0) {
      await client.patch(`/v1/ageRatingDeclarations/${encodeURIComponent(ageRatingDeclaration.id)}`, {
        data: {
          type: 'ageRatingDeclarations',
          id: ageRatingDeclaration.id,
          attributes: patchAge,
        },
      });
      actions.push('updated_age_rating');
    }
  }

  const availResult = await ensureTerritoryAvailability(client, app.id, excludedTerritories);
  if (availResult.action !== 'availability_unchanged') {
    actions.push(availResult.action);
  }

  const { version, localizations: verLocs, reviewDetail } = await fetchEditableVersionParts(client, app.id, shortVersion);
  const vAttr = version.attributes ?? {};
  if (
    vAttr.versionString !== shortVersion ||
    vAttr.copyright !== metadata.copyright ||
    vAttr.releaseType !== 'AFTER_APPROVAL'
  ) {
    await client.patch(`/v1/appStoreVersions/${encodeURIComponent(version.id)}`, {
      data: {
        type: 'appStoreVersions',
        id: version.id,
        attributes: {
          versionString: shortVersion,
          copyright: metadata.copyright,
          releaseType: 'AFTER_APPROVAL',
        },
      },
    });
    actions.push('updated_version_metadata');
  }

  const verLoc = verLocs.find((l) => l.attributes?.locale === locale);
  const verLocAttrs = {
    promotionalText: metadata.promotionalText,
    description: metadata.description,
    keywords: metadata.keywords,
    supportUrl: metadata.supportUrl,
    marketingUrl: metadata.marketingUrl,
  };
  if (verLoc) {
    const attr = verLoc.attributes ?? {};
    const needsUpdate = Object.entries(verLocAttrs).some(([k, v]) => attr[k] !== v);
    if (needsUpdate) {
      await client.patch(`/v1/appStoreVersionLocalizations/${encodeURIComponent(verLoc.id)}`, {
        data: {
          type: 'appStoreVersionLocalizations',
          id: verLoc.id,
          attributes: verLocAttrs,
        },
      });
      actions.push('updated_version_localization');
    }
  } else {
    await client.post('/v1/appStoreVersionLocalizations', {
      data: {
        type: 'appStoreVersionLocalizations',
        attributes: { locale, ...verLocAttrs },
        relationships: {
          appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } },
        },
      },
    });
    actions.push('created_version_localization');
  }

  const contact = await resolveContactDetails(client, reviewDetail, contactFromBundleId);
  if (!contact) {
    throw new Error('Review contact details could not be resolved; pass a source app or configure in ASC.');
  }
  const reviewAttrs = {
    ...contact,
    demoAccountRequired: false,
    notes: metadata.reviewNotes,
  };
  if (reviewDetail) {
    const curRev = reviewDetail.attributes ?? {};
    const needsReviewUpdate =
      curRev.demoAccountRequired !== false ||
      curRev.notes !== metadata.reviewNotes ||
      !curRev.contactEmail ||
      !curRev.contactPhone;
    if (needsReviewUpdate) {
      await client.patch(`/v1/appStoreReviewDetails/${encodeURIComponent(reviewDetail.id)}`, {
        data: {
          type: 'appStoreReviewDetails',
          id: reviewDetail.id,
          attributes: reviewAttrs,
        },
      });
      actions.push('updated_review_detail');
    }
  } else {
    await client.post('/v1/appStoreReviewDetails', {
      data: {
        type: 'appStoreReviewDetails',
        attributes: reviewAttrs,
        relationships: {
          appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } },
        },
      },
    });
    actions.push('created_review_detail');
  }

  return {
    appId: app.id,
    bundleId,
    versionId: version.id,
    versionString: shortVersion,
    availability: availResult,
    actions,
  };
}

/**
 * Poll App Store Connect until the target build is VALID and attach it to the
 * editable App Store version.
 */
export async function attachBuildToVersion({
  client,
  bundleId,
  shortVersion,
  buildNumber,
  timeoutMs = 15 * 60 * 1000,
  pollIntervalMs = 15 * 1000,
  sleepImpl = defaultSleep,
  nowMs = () => Date.now(),
  onProgress,
}) {
  if (!client) throw new Error('ASC client is required.');
  if (!shortVersion || !buildNumber) throw new Error('Both shortVersion and buildNumber are required.');
  const app = await fetchAppRecord(client, bundleId);
  const { version } = await fetchEditableVersionParts(client, app.id, shortVersion);
  const deadline = nowMs() + Math.max(0, Number(timeoutMs) || 0);

  let matchedBuild = null;
  while (true) {
    const params = new URLSearchParams({
      'filter[app]': app.id,
      'filter[version]': String(buildNumber),
      'filter[preReleaseVersion.version]': String(shortVersion),
      include: 'preReleaseVersion',
      limit: '10',
    });
    const resp = await client.get(`/v1/builds?${params.toString()}`);
    const builds = resp?.data ?? [];
    matchedBuild = builds[0] ?? null;
    const state = matchedBuild?.attributes?.processingState;
    if (state === 'VALID') break;
    if (state === 'FAILED' || state === 'INVALID') {
      throw new Error(`Build ${shortVersion} (${buildNumber}) failed App Store Connect processing (${state}).`);
    }
    if (nowMs() >= deadline) {
      throw new Error(`Timed out waiting for build ${shortVersion} (${buildNumber}) (last state: ${state ?? 'NOT_FOUND'}).`);
    }
    if (typeof onProgress === 'function') {
      onProgress(`Waiting for build ${shortVersion} (${buildNumber}) processing (state: ${state ?? 'NOT_FOUND'})...`);
    }
    await sleepImpl(pollIntervalMs);
  }

  await client.patch(`/v1/appStoreVersions/${encodeURIComponent(version.id)}/relationships/build`, {
    data: { type: 'builds', id: matchedBuild.id },
  });

  return {
    appId: app.id,
    versionId: version.id,
    versionString: shortVersion,
    buildId: matchedBuild.id,
    buildNumber: matchedBuild.attributes?.version ?? String(buildNumber),
    usesNonExemptEncryption: matchedBuild.attributes?.usesNonExemptEncryption ?? null,
    attached: true,
  };
}

/**
 * Upload ordered screenshots to an App Store version localization using the
 * 3-step App Store Connect media upload workflow.
 */
export async function uploadScreenshotsToSet({
  client,
  bundleId,
  shortVersion = '2.0.0',
  locale = DEFAULT_LOCALE,
  displayType,
  dir,
  replace = false,
  timeoutMs = 3 * 60 * 1000,
  pollIntervalMs = 3 * 1000,
  fetchImpl = globalThis.fetch,
  sleepImpl = defaultSleep,
  nowMs = () => Date.now(),
}) {
  if (!client) throw new Error('ASC client is required.');
  if (!displayType) throw new Error('--display-type is required (e.g. APP_IPHONE_67 or APP_IPAD_PRO_3GEN_129).');
  if (!dir || !fs.existsSync(dir)) throw new Error(`Screenshot directory not found: ${dir}`);

  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.(png|jpe?g)$/i.test(f) && !f.startsWith('.'))
    .sort((a, b) => a.localeCompare(b, 'en'));
  if (files.length === 0) throw new Error(`No PNG/JPEG screenshots found in ${dir}`);
  if (files.length > 10) throw new Error(`App Store allows at most 10 screenshots per set (found ${files.length}).`);

  const app = await fetchAppRecord(client, bundleId);
  const { version, localizations } = await fetchEditableVersionParts(client, app.id, shortVersion);
  const verLoc = localizations.find((l) => l.attributes?.locale === locale);
  if (!verLoc) {
    throw new Error(`Version localization "${locale}" not found on version ${version.attributes?.versionString}. Run sync-metadata first.`);
  }

  const setsResp = await client.get(
    `/v1/appStoreVersionLocalizations/${encodeURIComponent(verLoc.id)}/appScreenshotSets?limit=50&include=appScreenshots`,
  );
  let targetSet = (setsResp?.data ?? []).find((s) => s.attributes?.screenshotDisplayType === displayType);
  if (!targetSet) {
    const created = await client.post('/v1/appScreenshotSets', {
      data: {
        type: 'appScreenshotSets',
        attributes: { screenshotDisplayType: displayType },
        relationships: {
          appStoreVersionLocalization: {
            data: { type: 'appStoreVersionLocalizations', id: verLoc.id },
          },
        },
      },
    });
    targetSet = created.data;
  } else if (replace) {
    const existingIds = (targetSet.relationships?.appScreenshots?.data ?? []).map((r) => r.id);
    for (const id of existingIds) {
      await client.request('DELETE', `/v1/appScreenshots/${encodeURIComponent(id)}`);
    }
  }

  const uploaded = [];
  for (const fileName of files) {
    const filePath = path.join(dir, fileName);
    const bytes = fs.readFileSync(filePath);
    const md5Hex = crypto.createHash('md5').update(bytes).digest('hex');

    const reserve = await client.post('/v1/appScreenshots', {
      data: {
        type: 'appScreenshots',
        attributes: {
          fileName,
          fileSize: bytes.length,
        },
        relationships: {
          appScreenshotSet: {
            data: { type: 'appScreenshotSets', id: targetSet.id },
          },
        },
      },
    });
    const shotId = reserve.data.id;
    const ops = reserve.data.attributes?.uploadOperations ?? [];
    for (const op of ops) {
      const headers = {};
      for (const h of op.requestHeaders ?? []) {
        if (h?.name && h?.value !== undefined) headers[h.name] = h.value;
      }
      const chunk = bytes.subarray(op.offset, op.offset + op.length);
      const putResp = await fetchImpl(op.url, { method: op.method || 'PUT', headers, body: chunk });
      if (!putResp.ok) {
        throw new Error(`Screenshot chunk upload failed for ${fileName} (HTTP ${putResp.status}).`);
      }
    }

    await client.patch(`/v1/appScreenshots/${encodeURIComponent(shotId)}`, {
      data: {
        type: 'appScreenshots',
        id: shotId,
        attributes: {
          sourceFileChecksum: md5Hex,
          uploaded: true,
        },
      },
    });

    const deadline = nowMs() + timeoutMs;
    let deliveryState = '';
    while (true) {
      const check = await client.get(`/v1/appScreenshots/${encodeURIComponent(shotId)}`);
      const stateObj = check?.data?.attributes?.assetDeliveryState;
      deliveryState = stateObj?.state ?? '';
      if (deliveryState === 'COMPLETE') break;
      if (deliveryState === 'FAILED') {
        const errs = (stateObj?.errors ?? []).map((e) => e.description || e.code).join('; ');
        throw new Error(`Apple rejected screenshot ${fileName}: ${errs || 'FAILED'}`);
      }
      if (nowMs() >= deadline) {
        throw new Error(`Timed out waiting for screenshot ${fileName} processing (last state: ${deliveryState}).`);
      }
      await sleepImpl(pollIntervalMs);
    }

    uploaded.push({ id: shotId, fileName, bytes: bytes.length, state: deliveryState });
  }

  return {
    appId: app.id,
    versionId: version.id,
    locale,
    displayType,
    screenshotSetId: targetSet.id,
    uploaded,
  };
}

/**
 * Read back redacted App Store submission readiness for an app version.
 */
export async function readAppStoreStatus({ client, bundleId, shortVersion = '2.0.0', locale = DEFAULT_LOCALE }) {
  if (!client) throw new Error('ASC client is required.');
  const app = await fetchAppRecord(client, bundleId);
  const { appInfo, localizations: infoLocs, ageRatingDeclaration } = await fetchAppInfoParts(client, app.id);
  const { version, localizations: verLocs, reviewDetail, attachedBuild } = await fetchEditableVersionParts(
    client,
    app.id,
    shortVersion,
  );
  const infoLoc = infoLocs.find((l) => l.attributes?.locale === locale);
  const verLoc = verLocs.find((l) => l.attributes?.locale === locale);

  let screenshotSets = [];
  if (verLoc) {
    const setsResp = await client.get(
      `/v1/appStoreVersionLocalizations/${encodeURIComponent(verLoc.id)}/appScreenshotSets?limit=50&include=appScreenshots`,
    );
    const inc = setsResp?.included ?? [];
    screenshotSets = (setsResp?.data ?? []).map((s) => {
      const refs = s.relationships?.appScreenshots?.data ?? [];
      const states = refs.map((r) => inc.find((i) => i.type === 'appScreenshots' && i.id === r.id)?.attributes?.assetDeliveryState?.state ?? 'UNKNOWN');
      return {
        displayType: s.attributes?.screenshotDisplayType,
        count: refs.length,
        states,
      };
    });
  }

  let availSummary = null;
  try {
    const avail = await client.get(`/v2/appAvailabilities/${encodeURIComponent(app.id)}`);
    const { data: territories } = await fetchPaginated(
      client,
      `/v2/appAvailabilities/${encodeURIComponent(app.id)}/territoryAvailabilities?limit=200`,
    );
    const disabled = territories
      .filter((t) => t.attributes?.available === false)
      .map((t) => t.relationships?.territory?.data?.id ?? decodeTerritoryCode(t.id));
    availSummary = {
      availableInNewTerritories: avail.data?.attributes?.availableInNewTerritories ?? null,
      totalTerritories: territories.length,
      excludedTerritories: disabled,
    };
  } catch (error) {
    if (error instanceof AscApiError && error.status === 404) availSummary = { missing: true };
    else throw error;
  }

  return {
    appId: app.id,
    bundleId: app.attributes?.bundleId ?? bundleId,
    name: app.attributes?.name ?? null,
    contentRightsDeclaration: app.attributes?.contentRightsDeclaration ?? null,
    appInfoState: appInfo.attributes?.appStoreState ?? null,
    primaryCategory: appInfo.relationships?.primaryCategory?.data?.id ?? null,
    secondaryCategory: appInfo.relationships?.secondaryCategory?.data?.id ?? null,
    subtitle: infoLoc?.attributes?.subtitle ?? null,
    privacyPolicyUrl: infoLoc?.attributes?.privacyPolicyUrl ?? null,
    ageRatingConfigured: ageRatingDeclaration?.attributes?.violenceRealistic === 'NONE',
    availability: availSummary,
    versionId: version.id,
    versionString: version.attributes?.versionString ?? null,
    versionState: version.attributes?.appStoreState ?? null,
    releaseType: version.attributes?.releaseType ?? null,
    copyright: version.attributes?.copyright ?? null,
    attachedBuildNumber: attachedBuild?.attributes?.version ?? null,
    attachedBuildProcessingState: attachedBuild?.attributes?.processingState ?? null,
    hasDescription: Boolean(verLoc?.attributes?.description),
    hasKeywords: Boolean(verLoc?.attributes?.keywords),
    hasPromotionalText: Boolean(verLoc?.attributes?.promotionalText),
    supportUrl: verLoc?.attributes?.supportUrl ?? null,
    marketingUrl: verLoc?.attributes?.marketingUrl ?? null,
    reviewDetailConfigured: Boolean(
      reviewDetail?.attributes?.contactEmail &&
        reviewDetail?.attributes?.contactPhone &&
        reviewDetail?.attributes?.notes,
    ),
    demoAccountRequired: reviewDetail?.attributes?.demoAccountRequired ?? null,
    screenshotSets,
  };
}

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {
    version: '2.0.0',
    build: '',
    locale: DEFAULT_LOCALE,
    displayType: '',
    dir: '',
    replace: false,
    bundleId: '',
    contactFromBundleId: 'cn.gaofeng.oplfleetcockpit',
    timeoutSec: 900,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eqIdx = arg.indexOf('=');
    const key = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const readVal = () => {
      if (eqIdx !== -1) return arg.slice(eqIdx + 1);
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${key}`);
      i += 1;
      return argv[i];
    };
    switch (key) {
      case '--version':
        flags.version = readVal();
        break;
      case '--build':
        flags.build = readVal();
        break;
      case '--locale':
        flags.locale = readVal();
        break;
      case '--display-type':
        flags.displayType = readVal();
        break;
      case '--dir':
        flags.dir = readVal();
        break;
      case '--replace':
        flags.replace = true;
        break;
      case '--bundle-id':
        flags.bundleId = readVal();
        break;
      case '--contact-from':
        flags.contactFromBundleId = readVal();
        break;
      case '--timeout-sec':
        flags.timeoutSec = Number(readVal());
        break;
      default:
        throw new Error(`Unknown option: ${key}`);
    }
  }
  return { command: positionals[0] ?? '', flags };
}

async function runCli() {
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  const cfg = loadAscConfig({ required: true, bundleId: flags.bundleId || undefined });
  const client = createAscClient(cfg);

  switch (command) {
    case 'sync-metadata': {
      const res = await syncAppStoreMetadata({
        client,
        bundleId: cfg.bundleId,
        shortVersion: flags.version,
        locale: flags.locale,
        contactFromBundleId: flags.contactFromBundleId,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case 'attach-build': {
      const res = await attachBuildToVersion({
        client,
        bundleId: cfg.bundleId,
        shortVersion: flags.version,
        buildNumber: flags.build,
        timeoutMs: flags.timeoutSec * 1000,
        onProgress: (line) => console.log(line),
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case 'upload-screenshots': {
      const res = await uploadScreenshotsToSet({
        client,
        bundleId: cfg.bundleId,
        shortVersion: flags.version,
        locale: flags.locale,
        displayType: flags.displayType,
        dir: flags.dir,
        replace: flags.replace,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case 'status': {
      const res = await readAppStoreStatus({
        client,
        bundleId: cfg.bundleId,
        shortVersion: flags.version,
        locale: flags.locale,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    default:
      throw new Error(
        'Usage: node scripts/asc-appstore.mjs <sync-metadata|attach-build|upload-screenshots|status> [options]',
      );
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli().catch((error) => {
    console.error(error?.message || error);
    process.exit(1);
  });
}
