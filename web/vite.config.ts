import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformSync } from "esbuild";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "package.json"), "utf8")) as { version?: string };
const appVersion = (pkg.version ?? "2.1.0").trim();
const buildId = (process.env.OPL_BUILD_ID ?? appVersion).trim() || appVersion;

function inlineThemeBootPlugin(): Plugin {
  return {
    name: "inline-theme-boot",
    apply: "build",
    transformIndexHtml(html) {
      const bootRaw = readFileSync(resolve(import.meta.dirname, "public/theme-boot.js"), "utf8");
      const minified = transformSync(bootRaw, { minify: true, loader: "js", target: "es2020" })
        .code.trim()
        .replace(/<\/script/gi, "<\\/script");
      return html.replace(/<script\s+src="\/theme-boot\.js"><\/script>/i, `<script>${minified}</script>`);
    },
  };
}

export default defineConfig({
  plugins: [react(), inlineThemeBootPlugin()],
  define: {
    __OPL_LINK_BUILD_ID__: JSON.stringify(buildId),
  },
  build: {
    outDir: "dist/client",
    target: "es2023",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/react/") || id.includes("/node_modules/react-dom/") || id.includes("/node_modules/scheduler/")) {
            return "vendor-react";
          }
          return undefined;
        },
      },
    },
  },
});
