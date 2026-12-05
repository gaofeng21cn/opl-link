import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_ASC_BASE_URL = 'https://api.appstoreconnect.apple.com';
export const DEFAULT_BUNDLE_ID = 'com.onepersonlab.link';
export const DEFAULT_EXTERNAL_GROUP = 'OPL Link External';
export const DEFAULT_LOCALE = 'zh-Hans';
export const DEFAULT_CONFIG_REL_PATH = path.join('.config', 'opl', 'asc-testflight.json');
export const MAX_PUBLIC_LINK_LIMIT = 10000;

const READY_BETA_EXTERNAL_STATES = new Set([
  'IN_BETA_TESTING',
  'WAITING_FOR_BETA_REVIEW',
  'IN_BETA_REVIEW',
  'READY_FOR_BETA_TESTING',
  'BETA_APPROVED',
]);

const SUBMITTED_REVIEW_STATES = new Set([
  'APPROVED',
  'WAITING_FOR_REVIEW',
  'IN_REVIEW',
]);

function expandHome(filePath, homeDir) {
  if (!filePath || typeof filePath !== 'string') return '';
  if (filePath === '~') return homeDir;
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(homeDir, filePath.slice(2));
  }
  return filePath;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getDefaultAscConfigPath(homeDir = os.homedir()) {
  return path.join(homeDir, DEFAULT_CONFIG_REL_PATH);
}

/**
 * Load App Store Connect API configuration from explicit options, environment
 * variables, and the local JSON config file (outside Git).
 */
export function loadAscConfig(options = {}) {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? env.HOME ?? os.homedir();
  const required = Boolean(options.required);
  const configPath = expandHome(
    options.configPath ?? env.OPL_ASC_CONFIG_PATH ?? getDefaultAscConfigPath(homeDir),
    homeDir,
  );

  let fileConfig = {};
  let hasFile = false;
  if (configPath && fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Invalid App Store Connect config JSON at ${configPath}`);
    }
    fileConfig = parsed;
    hasFile = true;
  } else if (options.configPath || env.OPL_ASC_CONFIG_PATH) {
    throw new Error(`App Store Connect config file not found: ${configPath}`);
  }

  const keyId = String(options.keyId ?? env.OPL_ASC_KEY_ID ?? fileConfig.keyId ?? '').trim();
  const issuerId = String(options.issuerId ?? env.OPL_ASC_ISSUER_ID ?? fileConfig.issuerId ?? '').trim();
  const privateKeyPath = expandHome(
    String(options.privateKeyPath ?? env.OPL_ASC_PRIVATE_KEY_PATH ?? fileConfig.privateKeyPath ?? '').trim(),
    homeDir,
  );
  const inlinePrivateKey = String(options.privateKeyPem ?? env.OPL_ASC_PRIVATE_KEY ?? '').trim();
  const bundleId = String(options.bundleId ?? env.OPL_ASC_BUNDLE_ID ?? fileConfig.bundleId ?? DEFAULT_BUNDLE_ID).trim();
  const externalGroup = String(
    options.externalGroup ?? env.OPL_ASC_EXTERNAL_GROUP ?? fileConfig.externalGroup ?? DEFAULT_EXTERNAL_GROUP,
  ).trim();
  const baseUrl = String(options.baseUrl ?? env.OPL_ASC_BASE_URL ?? fileConfig.baseUrl ?? DEFAULT_ASC_BASE_URL).trim();

  const hasAnyAuth = Boolean(keyId || issuerId || privateKeyPath || inlinePrivateKey || hasFile);
  if (!hasAnyAuth) {
    if (required) {
      throw new Error(
        `App Store Connect API is not configured. Create ${configPath} or set OPL_ASC_KEY_ID, OPL_ASC_ISSUER_ID, and OPL_ASC_PRIVATE_KEY_PATH.`,
      );
    }
    return null;
  }

  const missing = [];
  if (!issuerId) missing.push('issuerId (OPL_ASC_ISSUER_ID)');
  if (!keyId) missing.push('keyId (OPL_ASC_KEY_ID)');
  if (!inlinePrivateKey && !privateKeyPath) missing.push('privateKeyPath (OPL_ASC_PRIVATE_KEY_PATH)');
  if (missing.length > 0) {
    throw new Error(`Incomplete App Store Connect API config; missing: ${missing.join(', ')}.`);
  }

  let privateKeyPem = inlinePrivateKey;
  if (!privateKeyPem) {
    if (!fs.existsSync(privateKeyPath)) {
      throw new Error(`App Store Connect private key file not found at ${privateKeyPath}.`);
    }
    privateKeyPem = fs.readFileSync(privateKeyPath, 'utf8');
  }
  if (!privateKeyPem.includes('BEGIN PRIVATE KEY')) {
    throw new Error(`Invalid .p8 private key format${privateKeyPath ? ` at ${privateKeyPath}` : ''}.`);
  }

  return {
    issuerId,
    keyId,
    privateKeyPath: privateKeyPath || null,
    privateKeyPem,
    bundleId,
    externalGroup,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    configPath: hasFile ? configPath : null,
  };
}

/**
 * Create a short-lived ES256 JWT for the App Store Connect API.
 */
export function createAscJwt({ issuerId, keyId, privateKeyPem, nowSec = Math.floor(Date.now() / 1000), ttlSec = 900 }) {
  if (!issuerId || !keyId || !privateKeyPem) {
    throw new Error('createAscJwt requires issuerId, keyId, and privateKeyPem.');
  }
  const safeTtl = Math.min(Math.max(Number(ttlSec) || 900, 60), 1200);
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: issuerId,
      iat: nowSec,
      exp: nowSec + safeTtl,
      aud: 'appstoreconnect-v1',
    }),
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key: privateKeyPem,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${signature.toString('base64url')}`;
}

export class AscApiError extends Error {
  constructor(message, { status, method, path: apiPath, errors = [] }) {
    super(message);
    this.name = 'AscApiError';
    this.status = status;
    this.method = method;
    this.apiPath = apiPath;
    this.errors = errors;
  }
}

function formatAscError(status, method, apiPath, rawBody) {
  let errors = [];
  let summary = '';
  try {
    const parsed = rawBody ? JSON.parse(rawBody) : null;
    if (Array.isArray(parsed?.errors)) {
      errors = parsed.errors;
      summary = errors
        .map((e) => [e.code, e.title, e.detail].filter(Boolean).join(': '))
        .filter(Boolean)
        .join(' | ');
    }
  } catch {
    summary = rawBody ? rawBody.slice(0, 300) : '';
  }
  const suffix = summary ? ` - ${summary}` : '';
  return new AscApiError(`App Store Connect API ${method} ${apiPath} failed (HTTP ${status})${suffix}`, {
    status,
    method,
    path: apiPath,
    errors,
  });
}

/**
 * Create a lightweight App Store Connect REST client backed by ES256 JWTs.
 */
export function createAscClient({
  issuerId,
  keyId,
  privateKeyPem,
  baseUrl = DEFAULT_ASC_BASE_URL,
  fetchImpl = globalThis.fetch,
  nowMs = () => Date.now(),
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch implementation is required for createAscClient.');
  }
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  let cachedToken = '';
  let tokenExpiresAtSec = 0;

  function getToken() {
    const nowSec = Math.floor(nowMs() / 1000);
    if (!cachedToken || nowSec >= tokenExpiresAtSec - 60) {
      const ttlSec = 900;
      cachedToken = createAscJwt({ issuerId, keyId, privateKeyPem, nowSec, ttlSec });
      tokenExpiresAtSec = nowSec + ttlSec;
    }
    return cachedToken;
  }

  async function request(method, apiPath, body) {
    const url = apiPath.startsWith('http://') || apiPath.startsWith('https://')
      ? apiPath
      : `${normalizedBase}${apiPath.startsWith('/') ? '' : '/'}${apiPath}`;
    const headers = {
      Authorization: `Bearer ${getToken()}`,
      Accept: 'application/json',
    };
    let serializedBody;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(body);
    }
    const response = await fetchImpl(url, {
      method,
      headers,
      body: serializedBody,
    });
    const text = await response.text();
    if (!response.ok) {
      throw formatAscError(response.status, method, apiPath, text);
    }
    if (!text) return null;
    return JSON.parse(text);
  }

  return {
    get: (apiPath) => request('GET', apiPath),
    post: (apiPath, body) => request('POST', apiPath, body),
    patch: (apiPath, body) => request('PATCH', apiPath, body),
    request,
  };
}

function findIncluded(included = [], type, id) {
  if (!id) return null;
  return included.find((item) => item?.type === type && item?.id === id) ?? null;
}

function extractBuildParts(response, shortVersion, buildNumber) {
  const builds = Array.isArray(response?.data) ? response.data : response?.data ? [response.data] : [];
  const included = Array.isArray(response?.included) ? response.included : [];
  const targetVersion = buildNumber === undefined || buildNumber === null ? null : String(buildNumber);
  const targetShort = shortVersion ? String(shortVersion) : null;

  const matched = builds.find((b) => {
    if (targetVersion !== null && String(b?.attributes?.version ?? '') !== targetVersion) return false;
    if (!targetShort) return true;
    const preRef = b?.relationships?.preReleaseVersion?.data;
    const pre = findIncluded(included, 'preReleaseVersions', preRef?.id);
    return !pre || String(pre?.attributes?.version ?? '') === targetShort;
  });

  if (!matched) return null;

  const preRef = matched.relationships?.preReleaseVersion?.data;
  const detailRef = matched.relationships?.buildBetaDetail?.data;
  const reviewRef = matched.relationships?.betaAppReviewSubmission?.data;
  const encRef = matched.relationships?.appEncryptionDeclaration?.data;

  const preReleaseVersion = findIncluded(included, 'preReleaseVersions', preRef?.id);
  const buildBetaDetail = findIncluded(included, 'buildBetaDetails', detailRef?.id);
  const betaAppReviewSubmission = findIncluded(included, 'betaAppReviewSubmissions', reviewRef?.id);
  const appEncryptionDeclaration = findIncluded(included, 'appEncryptionDeclarations', encRef?.id);
  const betaGroups = included.filter((item) => item?.type === 'betaGroups');

  return {
    build: matched,
    preReleaseVersion,
    buildBetaDetail,
    betaAppReviewSubmission,
    appEncryptionDeclaration,
    betaGroups,
  };
}

async function fetchBuildWithIncludes(client, { appId, buildId, shortVersion, buildNumber }) {
  const include = 'buildBetaDetail,appEncryptionDeclaration,preReleaseVersion,betaAppReviewSubmission,betaGroups';
  if (buildId) {
    const resp = await client.get(`/v1/builds/${encodeURIComponent(buildId)}?include=${include}`);
    return extractBuildParts(resp, shortVersion, buildNumber);
  }
  const params = new URLSearchParams({
    'filter[app]': appId,
    'filter[version]': String(buildNumber),
    include,
    limit: '10',
  });
  if (shortVersion) {
    params.set('filter[preReleaseVersion.version]', String(shortVersion));
  }
  const resp = await client.get(`/v1/builds?${params.toString()}`);
  return extractBuildParts(resp, shortVersion, buildNumber);
}

async function fetchLatestBuildWithIncludes(client, appId) {
  const include = 'buildBetaDetail,appEncryptionDeclaration,preReleaseVersion,betaAppReviewSubmission,betaGroups';
  const params = new URLSearchParams({
    'filter[app]': appId,
    sort: '-uploadedDate',
    include,
    limit: '10',
  });
  const resp = await client.get(`/v1/builds?${params.toString()}`);
  const builds = Array.isArray(resp?.data) ? resp.data : [];
  const candidate =
    builds.find((b) => b?.attributes?.expired !== true && b?.attributes?.processingState === 'VALID') ??
    builds.find((b) => b?.attributes?.expired !== true) ??
    builds[0];
  if (!candidate) return null;
  return extractBuildParts({ data: [candidate], included: resp?.included ?? [] }, null, null);
}

async function fetchAppAndBetaGroups(client, bundleId) {
  const appResp = await client.get(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=5`);
  const app = (appResp?.data ?? [])[0];
  if (!app) {
    throw new Error(`App not found in App Store Connect for bundleId "${bundleId}".`);
  }
  const groupsResp = await client.get(`/v1/apps/${encodeURIComponent(app.id)}/betaGroups?limit=200`);
  const allGroups = groupsResp?.data ?? [];
  return { app, allGroups };
}

function findExternalGroup(allGroups, groupName) {
  const externalGroups = allGroups.filter((g) => g?.attributes?.isInternalGroup === false);
  const group = externalGroups.find((g) => g?.attributes?.name === groupName);
  if (!group) {
    const names = externalGroups.map((g) => g?.attributes?.name).filter(Boolean).join(', ') || 'none';
    throw new Error(`External TestFlight group "${groupName}" not found (available external groups: ${names}).`);
  }
  return group;
}

function findManualInternalGroups(allGroups) {
  return allGroups.filter(
    (g) => g?.attributes?.isInternalGroup === true && g?.attributes?.hasAccessToAllBuilds === false,
  );
}

async function resolveAttachedGroupIds(client, buildParts) {
  const ids = new Set();
  for (const group of buildParts.betaGroups ?? []) {
    if (group?.id) ids.add(group.id);
  }
  const relData = buildParts.build?.relationships?.betaGroups?.data;
  if (Array.isArray(relData)) {
    for (const ref of relData) {
      if (ref?.id) ids.add(ref.id);
    }
    return ids;
  }
  const refreshed = await fetchBuildWithIncludes(client, { buildId: buildParts.build.id });
  for (const group of refreshed?.betaGroups ?? []) {
    if (group?.id) ids.add(group.id);
  }
  for (const ref of refreshed?.build?.relationships?.betaGroups?.data ?? []) {
    if (ref?.id) ids.add(ref.id);
  }
  return ids;
}

async function syncWhatsNew(client, buildId, whatsNew, locale = DEFAULT_LOCALE) {
  const text = String(whatsNew ?? '').trim();
  if (!text) return false;
  const resp = await client.get(`/v1/builds/${encodeURIComponent(buildId)}/betaBuildLocalizations?limit=50`);
  const existing = (resp?.data ?? []).find((item) => item?.attributes?.locale === locale);
  if (existing) {
    if (existing.attributes?.whatsNew === text) return false;
    await client.patch(`/v1/betaBuildLocalizations/${encodeURIComponent(existing.id)}`, {
      data: {
        type: 'betaBuildLocalizations',
        id: existing.id,
        attributes: { whatsNew: text },
      },
    });
    return true;
  }
  await client.post('/v1/betaBuildLocalizations', {
    data: {
      type: 'betaBuildLocalizations',
      attributes: { locale, whatsNew: text },
      relationships: {
        build: {
          data: { type: 'builds', id: buildId },
        },
      },
    },
  });
  return true;
}

async function ensureCompliance(client, appId, buildParts) {
  const usesNonExempt = buildParts.build?.attributes?.usesNonExemptEncryption;
  if (usesNonExempt !== null && usesNonExempt !== undefined) {
    return false;
  }
  const declResp = await client.get(
    `/v1/appEncryptionDeclarations?filter[app]=${encodeURIComponent(appId)}&limit=50`,
  );
  const declarations = declResp?.data ?? [];
  const candidate = declarations.find((d) => {
    const state = d?.attributes?.appEncryptionDeclarationState;
    return state === 'APPROVED' || state === 'EXEMPT' || d?.attributes?.exempt === true;
  });
  if (!candidate) {
    throw new Error(
      `Build ${buildParts.build.attributes?.version} is missing export compliance (usesNonExemptEncryption=null) and no approved/exempt App Encryption Declaration exists. Ensure ITSAppUsesNonExemptEncryption is set in Info.plist or answer export compliance once in App Store Connect.`,
    );
  }
  await client.post(`/v1/appEncryptionDeclarations/${encodeURIComponent(candidate.id)}/relationships/builds`, {
    data: [{ type: 'builds', id: buildParts.build.id }],
  });
  return true;
}

function buildStatusSummary({ app, group, internalGroups = [], attachedIds = new Set(), parts, attachedToGroup, actions }) {
  const internalBuildState = parts.buildBetaDetail?.attributes?.internalBuildState ?? null;
  const externalBuildState = parts.buildBetaDetail?.attributes?.externalBuildState ?? null;
  const betaReviewState = parts.betaAppReviewSubmission?.attributes?.betaReviewState ?? null;
  const autoNotifyEnabled = parts.buildBetaDetail?.attributes?.autoNotifyEnabled ?? null;
  return {
    appId: app.id,
    appName: app.attributes?.name ?? null,
    bundleId: app.attributes?.bundleId ?? null,
    buildId: parts.build.id,
    shortVersion: parts.preReleaseVersion?.attributes?.version ?? null,
    buildNumber: parts.build.attributes?.version ?? null,
    processingState: parts.build.attributes?.processingState ?? null,
    usesNonExemptEncryption: parts.build.attributes?.usesNonExemptEncryption ?? null,
    externalGroupId: group.id,
    externalGroupName: group.attributes?.name ?? null,
    attachedToExternalGroup: attachedToGroup,
    publicLinkEnabled: group.attributes?.publicLinkEnabled ?? null,
    publicLinkLimitEnabled: group.attributes?.publicLinkLimitEnabled ?? null,
    publicLinkLimit: group.attributes?.publicLinkLimit ?? null,
    publicLink: group.attributes?.publicLink ?? null,
    internalGroups: internalGroups.map((g) => ({
      id: g.id,
      name: g.attributes?.name ?? null,
      hasAccessToAllBuilds: g.attributes?.hasAccessToAllBuilds ?? null,
      attached: g.attributes?.hasAccessToAllBuilds === true || attachedIds.has(g.id),
    })),
    autoNotifyEnabled,
    internalBuildState,
    externalBuildState,
    betaReviewState,
    expirationDate: parts.build.attributes?.expirationDate ?? null,
    actions,
  };
}

function buildPublicLinkSummary({ app, group, actions }) {
  return {
    appId: app.id,
    appName: app.attributes?.name ?? null,
    bundleId: app.attributes?.bundleId ?? null,
    externalGroupId: group.id,
    externalGroupName: group.attributes?.name ?? null,
    publicLinkEnabled: group.attributes?.publicLinkEnabled ?? false,
    publicLinkLimitEnabled: group.attributes?.publicLinkLimitEnabled ?? false,
    publicLinkLimit: group.attributes?.publicLinkLimit ?? null,
    publicLink: group.attributes?.publicLink ?? null,
    actions,
  };
}

/**
 * Inspect or configure the TestFlight Public Link on an external beta group.
 * Passing enabled=true without limit (or limit='max') disables any artificial
 * cap so Apple's full TestFlight external capacity (10,000 testers) applies.
 */
export async function configureExternalPublicLink({
  client,
  bundleId = DEFAULT_BUNDLE_ID,
  groupName = DEFAULT_EXTERNAL_GROUP,
  enabled,
  limit,
  statusOnly = false,
}) {
  if (!client) throw new Error('ASC client is required.');
  const { app, allGroups } = await fetchAppAndBetaGroups(client, bundleId);
  const group = findExternalGroup(allGroups, groupName);

  if (statusOnly || enabled === undefined) {
    return buildPublicLinkSummary({ app, group, actions: [] });
  }

  let attributes;
  if (enabled) {
    const useMax = limit === undefined || limit === null || limit === '' || String(limit).trim().toLowerCase() === 'max';
    if (useMax) {
      attributes = {
        publicLinkEnabled: true,
        publicLinkLimitEnabled: false,
      };
    } else {
      const parsed = Number(limit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_PUBLIC_LINK_LIMIT) {
        throw new Error(`Invalid publicLinkLimit "${limit}". Expected an integer between 1 and ${MAX_PUBLIC_LINK_LIMIT}, or "max".`);
      }
      attributes = {
        publicLinkEnabled: true,
        publicLinkLimitEnabled: true,
        publicLinkLimit: parsed,
      };
    }
  } else {
    attributes = {
      publicLinkEnabled: false,
    };
  }

  const currentEnabled = group.attributes?.publicLinkEnabled === true;
  const currentLimitEnabled = group.attributes?.publicLinkLimitEnabled === true;
  const currentLimit = group.attributes?.publicLinkLimit ?? null;
  const alreadyMatches = enabled
    ? currentEnabled &&
      currentLimitEnabled === attributes.publicLinkLimitEnabled &&
      (!attributes.publicLinkLimitEnabled || currentLimit === attributes.publicLinkLimit)
    : !currentEnabled;

  if (alreadyMatches) {
    return buildPublicLinkSummary({ app, group, actions: [] });
  }

  const resp = await client.patch(`/v1/betaGroups/${encodeURIComponent(group.id)}`, {
    data: {
      type: 'betaGroups',
      id: group.id,
      attributes,
    },
  });
  const updatedGroup = resp?.data ?? (await client.get(`/v1/betaGroups/${encodeURIComponent(group.id)}`))?.data ?? group;
  const action = !enabled
    ? 'disabled_public_link'
    : currentEnabled
      ? 'updated_public_link'
      : 'enabled_public_link';
  return buildPublicLinkSummary({ app, group: updatedGroup, actions: [action] });
}

/**
 * Poll App Store Connect for a build, inspect or update compliance & localization,
 * attach it to manual internal groups (when enabled) and the target external
 * TestFlight group, enable auto-notify, and submit for Beta App Review idempotently.
 */
export async function distributeBuildToExternalGroup({
  client,
  bundleId = DEFAULT_BUNDLE_ID,
  shortVersion,
  buildNumber,
  latest = false,
  groupName = DEFAULT_EXTERNAL_GROUP,
  syncInternalGroups = true,
  whatsNew = '',
  locale = DEFAULT_LOCALE,
  timeoutMs = 15 * 60 * 1000,
  pollIntervalMs = 15 * 1000,
  statusOnly = false,
  sleepImpl = defaultSleep,
  nowMs = () => Date.now(),
  onProgress,
}) {
  if (!client) throw new Error('ASC client is required.');
  if (!latest && !buildNumber) throw new Error('buildNumber is required (or pass latest: true).');

  const { app, allGroups } = await fetchAppAndBetaGroups(client, bundleId);
  const group = findExternalGroup(allGroups, groupName);
  const internalGroups = allGroups.filter((g) => g?.attributes?.isInternalGroup === true);
  const manualInternalGroups = findManualInternalGroups(allGroups);

  const deadline = nowMs() + Math.max(0, Number(timeoutMs) || 0);
  const fetchTargetBuild = () =>
    latest
      ? fetchLatestBuildWithIncludes(client, app.id)
      : fetchBuildWithIncludes(client, { appId: app.id, shortVersion, buildNumber });
  let parts = await fetchTargetBuild();

  if (statusOnly) {
    if (!parts) {
      throw new Error(
        latest
          ? `No builds found in App Store Connect for ${bundleId}.`
          : `Build ${shortVersion ? `${shortVersion} ` : ''}(${buildNumber}) not found for ${bundleId}.`,
      );
    }
    const attachedIds = await resolveAttachedGroupIds(client, parts);
    return buildStatusSummary({
      app,
      group,
      internalGroups,
      attachedIds,
      parts,
      attachedToGroup: attachedIds.has(group.id),
      actions: [],
    });
  }

  while (true) {
    const state = parts?.build?.attributes?.processingState;
    if (state === 'VALID') break;
    if (state === 'FAILED' || state === 'INVALID') {
      throw new Error(
        `Build ${parts?.preReleaseVersion?.attributes?.version ?? shortVersion ?? ''} (${parts?.build?.attributes?.version ?? buildNumber ?? 'latest'}) failed App Store Connect processing (${state}).`,
      );
    }
    if (nowMs() >= deadline) {
      throw new Error(
        `Timed out waiting for build ${shortVersion ?? ''} (${buildNumber ?? 'latest'}) to finish processing (last state: ${state ?? 'NOT_FOUND'}).`,
      );
    }
    if (typeof onProgress === 'function') {
      onProgress(
        `Waiting for App Store Connect build ${parts?.preReleaseVersion?.attributes?.version ?? shortVersion ?? ''} (${parts?.build?.attributes?.version ?? buildNumber ?? 'latest'}) processing (state: ${state ?? 'PENDING'})...`,
      );
    }
    await sleepImpl(pollIntervalMs);
    parts = await fetchTargetBuild();
  }

  const actions = [];
  if (await ensureCompliance(client, app.id, parts)) {
    actions.push('linked_export_compliance');
  }
  if (await syncWhatsNew(client, parts.build.id, whatsNew, locale)) {
    actions.push('updated_whats_new');
  }

  const attachedIds = await resolveAttachedGroupIds(client, parts);
  if (syncInternalGroups) {
    let attachedAnyInternal = false;
    for (const internalGroup of manualInternalGroups) {
      if (!attachedIds.has(internalGroup.id)) {
        await client.post(`/v1/betaGroups/${encodeURIComponent(internalGroup.id)}/relationships/builds`, {
          data: [{ type: 'builds', id: parts.build.id }],
        });
        attachedIds.add(internalGroup.id);
        attachedAnyInternal = true;
      }
    }
    if (attachedAnyInternal) {
      actions.push('attached_internal_group');
    }
  }
  if (!attachedIds.has(group.id)) {
    await client.post(`/v1/betaGroups/${encodeURIComponent(group.id)}/relationships/builds`, {
      data: [{ type: 'builds', id: parts.build.id }],
    });
    attachedIds.add(group.id);
    actions.push('attached_external_group');
  }

  let detail = parts.buildBetaDetail;
  if (!detail) {
    const detailResp = await client.get(`/v1/builds/${encodeURIComponent(parts.build.id)}/buildBetaDetail`);
    detail = detailResp?.data ?? null;
  }
  if (detail && detail.attributes?.autoNotifyEnabled !== true) {
    await client.patch(`/v1/buildBetaDetails/${encodeURIComponent(detail.id)}`, {
      data: {
        type: 'buildBetaDetails',
        id: detail.id,
        attributes: { autoNotifyEnabled: true },
      },
    });
    actions.push('enabled_auto_notify');
  }

  const refreshedBeforeSubmit = await fetchBuildWithIncludes(client, { buildId: parts.build.id });
  const currentExtState = refreshedBeforeSubmit?.buildBetaDetail?.attributes?.externalBuildState ?? '';
  const currentReviewState = refreshedBeforeSubmit?.betaAppReviewSubmission?.attributes?.betaReviewState ?? '';
  const alreadySubmitted =
    READY_BETA_EXTERNAL_STATES.has(currentExtState) || SUBMITTED_REVIEW_STATES.has(currentReviewState);

  if (!alreadySubmitted) {
    if (currentExtState && currentExtState !== 'READY_FOR_BETA_SUBMISSION') {
      throw new Error(
        `Build ${parts?.preReleaseVersion?.attributes?.version ?? shortVersion ?? ''} (${parts?.build?.attributes?.version ?? buildNumber ?? 'latest'}) cannot be submitted to external testing from state ${currentExtState}.`,
      );
    }
    try {
      await client.post('/v1/betaAppReviewSubmissions', {
        data: {
          type: 'betaAppReviewSubmissions',
          relationships: {
            build: {
              data: { type: 'builds', id: parts.build.id },
            },
          },
        },
      });
      actions.push('submitted_beta_review');
    } catch (error) {
      if (error instanceof AscApiError && error.status === 409) {
        const afterConflict = await fetchBuildWithIncludes(client, { buildId: parts.build.id });
        const extAfter = afterConflict?.buildBetaDetail?.attributes?.externalBuildState ?? '';
        const revAfter = afterConflict?.betaAppReviewSubmission?.attributes?.betaReviewState ?? '';
        if (!READY_BETA_EXTERNAL_STATES.has(extAfter) && !SUBMITTED_REVIEW_STATES.has(revAfter)) {
          throw error;
        }
        actions.push('already_submitted_beta_review');
      } else {
        throw error;
      }
    }
  }

  const finalParts = await fetchBuildWithIncludes(client, { buildId: parts.build.id });
  const finalGroupIds = await resolveAttachedGroupIds(client, finalParts);
  return buildStatusSummary({
    app,
    group,
    internalGroups,
    attachedIds: finalGroupIds,
    parts: finalParts,
    attachedToGroup: finalGroupIds.has(group.id),
    actions,
  });
}

function extractPlistScalarViaPlutil(plistPath, keyPath) {
  try {
    const out = execFileSync('plutil', ['-extract', keyPath, 'raw', plistPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { available: true, value: out.trim() };
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return { available: false, value: '' };
    }
    return { available: true, value: '' };
  }
}

function extractXmlDictBlock(xml, keyName) {
  const keyMatch = new RegExp(`<key>\\s*${keyName}\\s*</key>\\s*<dict>`).exec(xml);
  if (!keyMatch) return null;
  let cursor = keyMatch.index + keyMatch[0].length;
  let depth = 1;
  const tagRe = /<\/?dict\b[^>]*>/g;
  tagRe.lastIndex = cursor;
  let match;
  while ((match = tagRe.exec(xml)) !== null) {
    if (match[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) return xml.slice(cursor, match.index);
    } else if (!match[0].endsWith('/>')) {
      depth += 1;
    }
  }
  return null;
}

function extractXmlString(xmlBlock, keyName) {
  if (!xmlBlock) return '';
  const match = new RegExp(`<key>\\s*${keyName}\\s*</key>\\s*<string>([^<]*)</string>`).exec(xmlBlock);
  return match ? match[1].trim() : '';
}

function extractPlistVersionsViaPython(plistPath) {
  try {
    const out = execFileSync(
      'python3',
      [
        '-c',
        [
          'import json, plistlib, sys',
          'with open(sys.argv[1], "rb") as fh:',
          '    doc = plistlib.load(fh)',
          'app = doc.get("ApplicationProperties") if isinstance(doc, dict) else None',
          'src = app if isinstance(app, dict) else (doc if isinstance(doc, dict) else {})',
          'short = str(src.get("CFBundleShortVersionString") or (doc.get("CFBundleShortVersionString") if isinstance(doc, dict) else "") or "").strip()',
          'build = str(src.get("CFBundleVersion") or (doc.get("CFBundleVersion") if isinstance(doc, dict) else "") or "").strip()',
          'print(json.dumps({"shortVersion": short, "buildNumber": build}))',
        ].join('\n'),
        plistPath,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const parsed = JSON.parse(out);
    return {
      available: true,
      shortVersion: String(parsed?.shortVersion ?? '').trim(),
      buildNumber: String(parsed?.buildNumber ?? '').trim(),
    };
  } catch {
    return { available: false, shortVersion: '', buildNumber: '' };
  }
}

/**
 * Read CFBundleShortVersionString and CFBundleVersion from an Xcode .xcarchive
 * Info.plist (or app Info.plist) without converting `<date>`/`<data>` keys to JSON.
 */
export function readArchiveVersions(archiveInfoPlistPath, options = {}) {
  const usePlutil = options.usePlutil !== false;
  const usePythonPlistlib = options.usePythonPlistlib !== false;
  let shortVersion = '';
  let buildNumber = '';
  let plutilAvailable = usePlutil;

  if (usePlutil) {
    const shortApp = extractPlistScalarViaPlutil(archiveInfoPlistPath, 'ApplicationProperties.CFBundleShortVersionString');
    plutilAvailable = shortApp.available;
    if (plutilAvailable) {
      shortVersion =
        shortApp.value ||
        extractPlistScalarViaPlutil(archiveInfoPlistPath, 'CFBundleShortVersionString').value;
      buildNumber =
        extractPlistScalarViaPlutil(archiveInfoPlistPath, 'ApplicationProperties.CFBundleVersion').value ||
        extractPlistScalarViaPlutil(archiveInfoPlistPath, 'CFBundleVersion').value;
    }
  }

  if (!plutilAvailable && usePythonPlistlib && fs.existsSync(archiveInfoPlistPath)) {
    const pyParsed = extractPlistVersionsViaPython(archiveInfoPlistPath);
    if (pyParsed.available) {
      shortVersion = pyParsed.shortVersion;
      buildNumber = pyParsed.buildNumber;
    }
  }

  if (!plutilAvailable && (!shortVersion || !buildNumber)) {
    const xml = fs.readFileSync(archiveInfoPlistPath, 'utf8');
    const appProps = extractXmlDictBlock(xml, 'ApplicationProperties');
    const block = appProps ?? xml;
    shortVersion = extractXmlString(block, 'CFBundleShortVersionString');
    buildNumber = extractXmlString(block, 'CFBundleVersion');
  }

  if (!shortVersion || !buildNumber) {
    throw new Error(`Unable to read CFBundleShortVersionString / CFBundleVersion from ${archiveInfoPlistPath}.`);
  }
  return { shortVersion, buildNumber };
}
