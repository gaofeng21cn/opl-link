import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "package.json"), "utf8")) as { version?: string };
const appVersion = (pkg.version ?? "2.1.0").trim();
const buildId = (process.env.OPL_BUILD_ID ?? appVersion).trim() || appVersion;

export default defineConfig({
  plugins: [react()],
  define: {
    __OPL_LINK_BUILD_ID__: JSON.stringify(buildId),
  },
  build: { outDir: "dist/client", target: "es2023" },
});
