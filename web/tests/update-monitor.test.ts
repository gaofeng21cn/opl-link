import assert from "node:assert/strict";
import test from "node:test";
import { evaluateNativeUpdateProbe, evaluateWebVersionUpdate } from "../src/update-monitor.ts";
import { getWebBuildId, OPL_LINK_VERSION } from "../src/version.ts";

test("evaluateWebVersionUpdate detects live buildId or version changes and ignores identical builds", () => {
  assert.equal(
    evaluateWebVersionUpdate({ version: "2.1.0", buildId: "2.1.0+abc123" }, { version: "2.1.0", buildId: "2.1.0+abc123" }),
    null,
  );
  assert.equal(evaluateWebVersionUpdate({ version: "2.1.0", buildId: "2.1.0" }, {}), null);

  const sameSemverHotfix = evaluateWebVersionUpdate(
    { version: "2.1.0", buildId: "2.1.0+abc123" },
    { version: "2.1.0", buildId: "2.1.0+def456" },
  );
  assert.equal(sameSemverHotfix?.kind, "web");
  assert.equal(sameSemverHotfix?.key, "web:2.1.0+def456");
  assert.equal(sameSemverHotfix?.version, "2.1.0");

  const nextRelease = evaluateWebVersionUpdate(
    { version: "2.1.0", buildId: "2.1.0+abc123" },
    { version: "2.2.0", buildId: "2.2.0+999000" },
  );
  assert.equal(nextRelease?.kind, "web");
  assert.equal(nextRelease?.version, "2.2.0");
  assert.match(nextRelease?.title ?? "", /v2\.2\.0/);
});

test("evaluateNativeUpdateProbe surfaces banner only when Android reports update_available", () => {
  assert.equal(evaluateNativeUpdateProbe(null), null);
  assert.equal(
    evaluateNativeUpdateProbe({ supported: false, status: "unsupported", message: "" }),
    null,
  );
  assert.equal(
    evaluateNativeUpdateProbe({ supported: true, status: "up_to_date", message: "当前已是最新版本" }),
    null,
  );

  const available = evaluateNativeUpdateProbe({
    supported: true,
    status: "update_available",
    latestVersion: "2.1.0",
    tag: "v2.1.0",
    message: "发现新版本 v2.1.0",
  });
  assert.equal(available?.kind, "android");
  assert.equal(available?.key, "android:2.1.0");
  assert.equal(available?.version, "2.1.0");
  assert.equal(available?.actionLabel, "立即更新");
});

test("getWebBuildId falls back to OPL_LINK_VERSION and reads global build ID injection", () => {
  const globalObj = globalThis as { __OPL_LINK_BUILD_ID__?: unknown };
  const prev = globalObj.__OPL_LINK_BUILD_ID__;
  try {
    delete globalObj.__OPL_LINK_BUILD_ID__;
    assert.equal(getWebBuildId(), OPL_LINK_VERSION);

    globalObj.__OPL_LINK_BUILD_ID__ = "  2.1.0+deadbeef1234  ";
    assert.equal(getWebBuildId(), "2.1.0+deadbeef1234");
  } finally {
    if (prev === undefined) {
      delete globalObj.__OPL_LINK_BUILD_ID__;
    } else {
      globalObj.__OPL_LINK_BUILD_ID__ = prev;
    }
  }
});
