#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  configureExternalPublicLink,
  createAscClient,
  distributeBuildToExternalGroup,
  loadAscConfig,
  readArchiveVersions,
} from './asc-testflight.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = [
  'Usage:',
  '  node scripts/distribute-ios.mjs archive /absolute/output-directory',
  '  node scripts/distribute-ios.mjs export /absolute/output-directory',
  '  node scripts/distribute-ios.mjs upload /absolute/output-directory [--no-external] [--no-internal] [--whats-new "..."] [--group "..."] [--timeout-sec 900]',
  '  node scripts/distribute-ios.mjs distribute-external (--latest | --version <shortVersion> --build <buildNumber>) [--no-internal] [--whats-new "..."] [--group "..."] [--timeout-sec 900]',
  '  node scripts/distribute-ios.mjs status (--latest | --version <shortVersion> --build <buildNumber>) [--group "..."]',
  '  node scripts/distribute-ios.mjs public-link [--enable|--disable] [--limit <1..10000|max>] [--group "..."]',
].join('\n');

function parseArgs(argv) {
  const positionals = [];
  const flags = {
    noExternal: false,
    noInternal: false,
    latest: false,
    enable: false,
    disable: false,
    limit: '',
    whatsNew: '',
    group: '',
    version: '',
    build: '',
    timeoutSec: 900,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eqIndex = arg.indexOf('=');
    const key = eqIndex === -1 ? arg : arg.slice(0, eqIndex);
    const readValue = () => {
      if (eqIndex !== -1) return arg.slice(eqIndex + 1);
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${key}.\n${USAGE}`);
      i += 1;
      return argv[i];
    };

    switch (key) {
      case '--no-external':
        flags.noExternal = true;
        break;
      case '--no-internal':
        flags.noInternal = true;
        break;
      case '--latest':
        flags.latest = true;
        break;
      case '--enable':
        flags.enable = true;
        break;
      case '--disable':
        flags.disable = true;
        break;
      case '--limit':
        flags.limit = readValue();
        break;
      case '--whats-new':
        flags.whatsNew = readValue();
        break;
      case '--group':
        flags.group = readValue();
        break;
      case '--version':
        flags.version = readValue();
        break;
      case '--build':
        flags.build = readValue();
        break;
      case '--timeout-sec': {
        const parsed = Number(readValue());
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new Error(`Invalid --timeout-sec value.\n${USAGE}`);
        }
        flags.timeoutSec = parsed;
        break;
      }
      default:
        throw new Error(`Unknown option: ${key}\n${USAGE}`);
    }
  }

  return { mode: positionals[0] ?? '', positionals: positionals.slice(1), flags };
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function requireTeamID() {
  const teamID = (process.env.OPL_APPLE_TEAM_ID ?? '').trim();
  if (!/^[A-Z0-9]{10}$/.test(teamID)) {
    throw new Error('Set OPL_APPLE_TEAM_ID to your 10-character Apple Developer Team ID before running archive/export/upload.');
  }
  return teamID;
}

function buildXcodeAuthArgs() {
  const ascConfig = loadAscConfig({ required: false });
  if (!ascConfig?.privateKeyPath || !ascConfig?.keyId || !ascConfig?.issuerId) {
    return [];
  }
  if (!existsSync(ascConfig.privateKeyPath)) {
    return [];
  }
  return [
    '-authenticationKeyPath',
    ascConfig.privateKeyPath,
    '-authenticationKeyID',
    ascConfig.keyId,
    '-authenticationKeyIssuerID',
    ascConfig.issuerId,
  ];
}

async function runExternalDistribution({ shortVersion, buildNumber, flags, required }) {
  const ascConfig = loadAscConfig({
    required,
    externalGroup: flags.group || undefined,
  });
  if (!ascConfig) {
    console.log(
      'App Store Connect API is not configured (~/.config/opl/asc-testflight.json or OPL_ASC_* env vars); skipping automatic external TestFlight distribution. See docs/ios-distribution.md.',
    );
    return null;
  }

  const client = createAscClient(ascConfig);
  const summary = await distributeBuildToExternalGroup({
    client,
    bundleId: ascConfig.bundleId,
    shortVersion,
    buildNumber,
    groupName: ascConfig.externalGroup,
    syncInternalGroups: !flags.noInternal,
    whatsNew: flags.whatsNew,
    timeoutMs: flags.timeoutSec * 1000,
    onProgress: (line) => console.log(line),
  });
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

async function main() {
  const { mode, positionals, flags } = parseArgs(process.argv.slice(2));
  if (!['archive', 'export', 'upload', 'distribute-external', 'status', 'public-link'].includes(mode)) {
    throw new Error(USAGE);
  }

  if (mode === 'public-link') {
    if (flags.enable && flags.disable) {
      throw new Error(`--enable and --disable cannot be used together.\n${USAGE}`);
    }
    const ascConfig = loadAscConfig({
      required: true,
      externalGroup: flags.group || undefined,
    });
    const client = createAscClient(ascConfig);
    const enabled = flags.enable ? true : flags.disable ? false : undefined;
    const summary = await configureExternalPublicLink({
      client,
      bundleId: ascConfig.bundleId,
      groupName: ascConfig.externalGroup,
      enabled,
      limit: flags.limit || undefined,
      statusOnly: enabled === undefined,
    });
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (mode === 'status' || mode === 'distribute-external') {
    const shortVersion = flags.version.trim();
    const buildNumber = flags.build.trim();
    if (!flags.latest && (!shortVersion || !buildNumber)) {
      throw new Error(`Pass --latest or both --version and --build for ${mode}.\n${USAGE}`);
    }
    const ascConfig = loadAscConfig({
      required: true,
      externalGroup: flags.group || undefined,
    });
    const client = createAscClient(ascConfig);
    const summary = await distributeBuildToExternalGroup({
      client,
      bundleId: ascConfig.bundleId,
      shortVersion: flags.latest ? undefined : shortVersion,
      buildNumber: flags.latest ? undefined : buildNumber,
      latest: flags.latest,
      groupName: ascConfig.externalGroup,
      syncInternalGroups: !flags.noInternal,
      whatsNew: flags.whatsNew,
      timeoutMs: flags.timeoutSec * 1000,
      statusOnly: mode === 'status',
      onProgress: (line) => console.log(line),
    });
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const directory = positionals[0] ?? '';
  if (!directory || !path.isAbsolute(directory)) {
    throw new Error(USAGE);
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const archive = path.join(directory, 'OPLLink.xcarchive');
  const teamID = requireTeamID();

  if (mode === 'archive') {
    if (existsSync(archive)) throw new Error('Archive already exists; use a new directory for changed source.');
    run('xcodegen', ['generate']);
    run('xcodebuild', [
      'archive',
      '-project',
      'OPLLink.xcodeproj',
      '-scheme',
      'OPLLink',
      '-configuration',
      'Release',
      '-destination',
      'generic/platform=iOS',
      '-archivePath',
      archive,
      `DEVELOPMENT_TEAM=${teamID}`,
      '-allowProvisioningUpdates',
      ...buildXcodeAuthArgs(),
    ]);
    return;
  }

  const archiveInfoPlist = path.join(archive, 'Info.plist');
  if (!existsSync(archiveInfoPlist)) {
    throw new Error('Create and verify the archive before export or upload.');
  }
  const optionsPlist = path.join(directory, mode === 'upload' ? 'UploadOptions.plist' : 'ExportOptions.plist');
  writeFileSync(
    optionsPlist,
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>method</key><string>app-store-connect</string><key>destination</key><string>${mode === 'upload' ? 'upload' : 'export'}</string><key>signingStyle</key><string>automatic</string><key>teamID</key><string>${teamID}</string><key>manageAppVersionAndBuildNumber</key><false/><key>uploadSymbols</key><true/></dict></plist>`,
    { mode: 0o600 },
  );
  run('xcodebuild', [
    '-exportArchive',
    '-archivePath',
    archive,
    '-exportOptionsPlist',
    optionsPlist,
    '-exportPath',
    path.join(directory, 'export'),
    '-allowProvisioningUpdates',
    ...buildXcodeAuthArgs(),
  ]);

  if (mode === 'upload' && !flags.noExternal) {
    const { shortVersion, buildNumber } = readArchiveVersions(archiveInfoPlist);
    await runExternalDistribution({ shortVersion, buildNumber, flags, required: false });
  }
}

await main();
