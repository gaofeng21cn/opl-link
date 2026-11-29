#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [mode, directory] = process.argv.slice(2);
if (!['archive', 'export', 'upload'].includes(mode) || !directory || !path.isAbsolute(directory)) {
  throw Error('Usage: node scripts/distribute-ios.mjs archive|export|upload /absolute/output-directory');
}
mkdirSync(directory, { recursive: true, mode: 0o700 });
const archive = path.join(directory, 'OPLLink.xcarchive');
const teamID = (process.env.OPL_APPLE_TEAM_ID ?? '').trim();
if (!/^[A-Z0-9]{10}$/.test(teamID)) {
  throw Error('Set OPL_APPLE_TEAM_ID to your 10-character Apple Developer Team ID before running archive/export/upload.');
}
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (mode === 'archive') {
  if (existsSync(archive)) throw Error('Archive already exists; use a new directory for changed source.');
  run('xcodegen', ['generate']);
  run('xcodebuild', ['archive', '-project', 'OPLLink.xcodeproj', '-scheme', 'OPLLink', '-configuration', 'Release', '-destination', 'generic/platform=iOS', '-archivePath', archive, `DEVELOPMENT_TEAM=${teamID}`, '-allowProvisioningUpdates']);
} else {
  if (!existsSync(path.join(archive, 'Info.plist'))) throw Error('Create and verify the archive before export or upload.');
  const options = path.join(directory, mode === 'upload' ? 'UploadOptions.plist' : 'ExportOptions.plist');
  writeFileSync(options, `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>method</key><string>app-store-connect</string><key>destination</key><string>${mode === 'upload' ? 'upload' : 'export'}</string><key>signingStyle</key><string>automatic</string><key>teamID</key><string>${teamID}</string><key>manageAppVersionAndBuildNumber</key><false/><key>uploadSymbols</key><true/></dict></plist>`, { mode: 0o600 });
  run('xcodebuild', ['-exportArchive', '-archivePath', archive, '-exportOptionsPlist', options, '-exportPath', path.join(directory, 'export'), '-allowProvisioningUpdates']);
}
