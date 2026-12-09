#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9]+(?:\.\d+)?)?$/;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function updateJsonVersion(relPath, targetVersion) {
  const fullPath = resolve(root, relPath);
  if (!existsSync(fullPath)) return;
  const raw = readFileSync(fullPath, "utf8");
  const parsed = JSON.parse(raw);
  parsed.version = targetVersion;
  if (parsed.packages && parsed.packages[""] && typeof parsed.packages[""] === "object") {
    parsed.packages[""].version = targetVersion;
  }
  writeFileSync(fullPath, JSON.stringify(parsed, null, 2) + "\n", "utf8");
}

function replaceRequired(relPath, pattern, replacement, label) {
  const fullPath = resolve(root, relPath);
  const prev = readFileSync(fullPath, "utf8");
  if (!pattern.test(prev)) {
    throw new Error(`Unable to locate ${label} in ${relPath}`);
  }
  const next = prev.replace(pattern, replacement);
  if (next !== prev) writeFileSync(fullPath, next, "utf8");
}

const cliArgs = process.argv.slice(2);
let explicitVersion = "";
let explicitVersionCode = "";

for (let i = 0; i < cliArgs.length; i += 1) {
  const arg = cliArgs[i];
  if (arg === "--android-version-code" && cliArgs[i + 1]) {
    explicitVersionCode = cliArgs[i + 1];
    i += 1;
  } else if (!arg.startsWith("-")) {
    explicitVersion = arg.replace(/^v/, "").trim();
  }
}

const rootPkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const version = explicitVersion || String(rootPkg.version || "").trim();
if (!SEMVER_RE.test(version)) {
  throw new Error(`Invalid SemVer version: "${version}"`);
}

updateJsonVersion("package.json", version);
updateJsonVersion("web/package.json", version);
updateJsonVersion("web/package-lock.json", version);
updateJsonVersion("service/package.json", version);
updateJsonVersion("service/package-lock.json", version);

const baseMarketingVersion = version.split("-")[0];
replaceRequired(
  "project.yml",
  /MARKETING_VERSION:\s*"[^"]+"/,
  `MARKETING_VERSION: "${baseMarketingVersion}"`,
  "MARKETING_VERSION",
);

replaceRequired(
  "android/app/build.gradle.kts",
  /versionName\s*=\s*"[^"]+"/,
  `versionName = "${version}"`,
  "android versionName",
);

if (explicitVersionCode) {
  if (!/^\d+$/.test(explicitVersionCode) || Number(explicitVersionCode) < 1) {
    throw new Error(`Invalid --android-version-code: ${explicitVersionCode}`);
  }
  replaceRequired(
    "android/app/build.gradle.kts",
    /versionCode\s*=\s*\d+/,
    `versionCode = ${explicitVersionCode}`,
    "android versionCode",
  );
}

replaceRequired(
  "Sources/OPLLink/NativeBridge.swift",
  /\(Bundle\.main\.infoDictionary\?\["CFBundleShortVersionString"\] as\? String\) \?\? "[^"]+"/,
  `(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "${baseMarketingVersion}"`,
  "iOS NativeBridge fallback version",
);

replaceRequired(
  "web/src/version.ts",
  /export const OPL_LINK_VERSION = "[^"]+";/,
  `export const OPL_LINK_VERSION = "${version}";`,
  "OPL_LINK_VERSION",
);

console.log(`Synchronized OPL Link version -> ${version}`);
