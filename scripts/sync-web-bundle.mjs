import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const src = resolve(root, "web/dist/client");

if (!existsSync(resolve(src, "index.html"))) {
  throw new Error(`Missing built Web SPA at ${src}. Run "npm run build --prefix web" first.`);
}

const targets = [
  resolve(root, "Resources/WebApp"),
  resolve(root, "android/app/src/main/assets/web"),
];

for (const dest of targets) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true });
  console.log(`Synced Web SPA -> ${dest}`);
}
