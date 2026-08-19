import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(packageRoot, '../..');
const sourcePath = path.join(repositoryRoot, 'release-cohort.json');
const targetPath = path.join(packageRoot, 'release-cohort.json');
const sourceBytes = fs.readFileSync(sourcePath);
const targetBytes = fs.existsSync(targetPath) ? fs.readFileSync(targetPath) : null;

if (!targetBytes || !sourceBytes.equals(targetBytes)) fs.writeFileSync(targetPath, sourceBytes);
console.log(JSON.stringify({ source: 'release-cohort.json', target: 'packages/opl-link-desktop-connector/release-cohort.json', bytes: sourceBytes.length }));
