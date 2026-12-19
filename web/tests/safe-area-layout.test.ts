import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const cssPath = path.resolve(import.meta.dirname, "../src/styles/app.css");
const css = readFileSync(cssPath, "utf8");

function extractBlock(source: string, anchor: string): string {
  const idx = source.indexOf(anchor);
  assert.notEqual(idx, -1, `Expected CSS anchor "${anchor}" to exist`);
  const braceStart = source.indexOf("{", idx);
  assert.notEqual(braceStart, -1, `Expected "{" after "${anchor}"`);
  let depth = 0;
  for (let i = braceStart; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(braceStart + 1, i);
      }
    }
  }
  throw new Error(`Unclosed CSS block for "${anchor}"`);
}

test("app.css removes dead .app-shell selector and declares asymmetric safe-area & occlusion variables", () => {
  assert.equal(/\.app-shell\b/.test(css), false, "Dead .app-shell selector must be removed");
  for (const token of [
    "--safe-top: env(safe-area-inset-top, 0px)",
    "--safe-right: env(safe-area-inset-right, 0px)",
    "--safe-bottom: env(safe-area-inset-bottom, 0px)",
    "--safe-left: env(safe-area-inset-left, 0px)",
    "--opl-occlusion-top: 0px",
    "--opl-occlusion-top-left: 0px",
    "--opl-occlusion-top-right: 0px",
  ]) {
    assert.ok(css.includes(token), `Missing token declaration: ${token}`);
  }
});

test("top headers and drawers consume safe-area and occlusion variables asymmetrically", () => {
  const stageHeader = extractBlock(css, ".stage-header {");
  assert.match(stageHeader, /var\(--safe-top\)/);
  assert.match(stageHeader, /var\(--opl-occlusion-top\)/);
  assert.match(stageHeader, /var\(--safe-right\)/);
  assert.match(stageHeader, /var\(--opl-occlusion-top-right\)/);
  assert.match(stageHeader, /var\(--main-safe-left\)/);
  assert.match(stageHeader, /var\(--main-occlusion-top-left\)/);

  const publicNavWrap = extractBlock(css, ".public-nav-wrap {");
  assert.match(publicNavWrap, /var\(--safe-top\)/);
  assert.match(publicNavWrap, /var\(--opl-occlusion-top\)/);

  const publicNav = extractBlock(css, ".public-nav {");
  assert.match(publicNav, /var\(--safe-right\)/);
  assert.match(publicNav, /var\(--opl-occlusion-top-right\)/);
  assert.match(publicNav, /var\(--safe-left\)/);
  assert.match(publicNav, /var\(--opl-occlusion-top-left\)/);

  const inspectorHead = extractBlock(css, ".inspector-head {");
  assert.match(inspectorHead, /var\(--safe-top\)/);
  assert.match(inspectorHead, /var\(--opl-occlusion-top\)/);
  assert.match(inspectorHead, /var\(--safe-right\)/);
  assert.match(inspectorHead, /var\(--opl-occlusion-top-right\)/);

  const sidebarBrandBar = extractBlock(css, ".sidebar-brand-bar {");
  assert.match(sidebarBrandBar, /var\(--safe-top\)/);
  assert.match(sidebarBrandBar, /var\(--opl-occlusion-top\)/);
  assert.match(sidebarBrandBar, /var\(--opl-occlusion-top-left\)/);
});

test("modals and popovers bound width and height inside safe areas", () => {
  const modal = extractBlock(css, "dialog:modal {");
  assert.match(modal, /var\(--safe-left\)/);
  assert.match(modal, /var\(--safe-right\)/);
  assert.match(modal, /var\(--safe-top\)/);
  assert.match(modal, /var\(--safe-bottom\)/);

  const popover = extractBlock(css, "[popover].popover-panel {");
  assert.match(popover, /var\(--safe-left\)/);
  assert.match(popover, /var\(--safe-right\)/);
});

test("responsive breakpoints do not overwrite .stage-header safe-area padding with shorthand padding", () => {
  const bp840 = extractBlock(css, "@media (max-width: 840px) {");
  const bp840Header = extractBlock(bp840, ".stage-header {");
  assert.equal(/\bpadding\s*:/.test(bp840Header), false, "840px breakpoint must update --header-px, not shorthand padding");
  assert.match(bp840Header, /--header-px\s*:/);

  const bp640 = extractBlock(css, "@media (max-width: 640px) {");
  const bp640Header = extractBlock(bp640, ".stage-header {");
  assert.equal(/\bpadding\s*:/.test(bp640Header), false, "640px breakpoint must update --header-px, not shorthand padding");
  assert.match(bp640Header, /--header-px\s*:/);
});
