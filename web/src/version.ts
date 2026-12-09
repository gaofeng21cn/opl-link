export const OPL_LINK_VERSION = "2.1.0";

export function getWebBuildId(): string {
  const candidate = (globalThis as { __OPL_LINK_BUILD_ID__?: unknown }).__OPL_LINK_BUILD_ID__;
  if (typeof candidate === "string" && candidate.trim()) {
    return candidate.trim();
  }
  return OPL_LINK_VERSION;
}
