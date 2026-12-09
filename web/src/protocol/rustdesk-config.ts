import type { DesktopInfo } from "./types.ts";

export const DEFAULT_DESK_ORIGIN = "https://desk.medopl.com";

export interface RustDeskServerFields {
  host?: string;
  relay?: string;
  api?: string;
  key?: string;
}

export interface DeskLaunchUrlParams {
  deskUrl?: string;
  linkHostId?: string;
  alias?: string;
  hostname?: string;
  platform?: string;
  crossdeskDeviceId?: string;
  rustdeskDeviceId?: string;
  syncOnly?: boolean;
}

interface OriginConstructorLike {
  from(input: unknown): { isSameOrigin(other: unknown): boolean };
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function decodeBase64Utf8(paddedBase64: string): string {
  if (typeof atob === "function") {
    const binary = atob(paddedBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(paddedBase64, "base64").toString("utf8");
}

/** Decode RustDesk's unpadded reversed-base64 config string fail-open. */
export function decodeRustDeskConfigString(encoded?: string): RustDeskServerFields | null {
  const raw = cleanString(encoded);
  if (!raw) return null;
  try {
    const reversed = Array.from(raw).reverse().join("").replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (reversed.length % 4)) % 4;
    const padded = reversed + "=".repeat(padLen);
    const parsed = JSON.parse(decodeBase64Utf8(padded)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const result: RustDeskServerFields = {
      ...(cleanString(parsed.host) ? { host: cleanString(parsed.host) } : {}),
      ...(cleanString(parsed.relay) ? { relay: cleanString(parsed.relay) } : {}),
      ...(cleanString(parsed.api) ? { api: cleanString(parsed.api) } : {}),
      ...(cleanString(parsed.key) ? { key: cleanString(parsed.key) } : {}),
    };
    return Object.keys(result).length > 0 ? result : null;
  } catch {
    return null;
  }
}

/** Merge explicit DesktopInfo server metadata with decoded configString fallback fields. */
export function resolveRustDeskServerFields(info?: Pick<DesktopInfo, "serverHost" | "relayHost" | "apiServer" | "serverKey" | "configString"> | null): RustDeskServerFields {
  const decoded = decodeRustDeskConfigString(info?.configString);
  const host = cleanString(info?.serverHost) ?? decoded?.host;
  const relay = cleanString(info?.relayHost) ?? decoded?.relay ?? host;
  const api = cleanString(info?.apiServer) ?? decoded?.api ?? (host ? `https://${host}` : undefined);
  const key = cleanString(info?.serverKey) ?? decoded?.key;
  return {
    ...(host ? { host } : {}),
    ...(relay ? { relay } : {}),
    ...(api ? { api } : {}),
    ...(key ? { key } : {}),
  };
}

/** Build the standard RustDesk QR configuration string. */
export function buildRustDeskQrPayload(fields: RustDeskServerFields): string | null {
  const host = cleanString(fields.host);
  const key = cleanString(fields.key);
  if (!host || !key) return null;
  const relay = cleanString(fields.relay) ?? host;
  const api = cleanString(fields.api);
  return `config=${JSON.stringify({
    host,
    relay,
    ...(api ? { api } : {}),
    key,
  })}`;
}

/** Resolve a safe HTTPS (or loopback HTTP) OPL Desk origin. */
export function resolveSafeDeskOrigin(raw?: string): string {
  const cleaned = cleanString(raw);
  if (!cleaned) return DEFAULT_DESK_ORIGIN;
  try {
    const parsed = new URL(cleaned);
    const isLoopback = parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
    if (parsed.protocol === "https:" || isLoopback) {
      return parsed.origin;
    }
  } catch {
    // Fall back to canonical OPL Desk origin.
  }
  return DEFAULT_DESK_ORIGIN;
}

/** Build the OPL Desk /launch entry URL without placing any secret in query parameters. */
export function buildDeskLaunchUrl(params: DeskLaunchUrlParams): string {
  const base = resolveSafeDeskOrigin(params.deskUrl);
  const url = new URL("/launch", base);
  const append = (key: string, value: string | undefined) => {
    const clean = cleanString(value);
    if (clean) url.searchParams.set(key, clean);
  };
  append("host_id", params.linkHostId);
  append("alias", params.alias);
  append("hostname", params.hostname);
  append("platform", params.platform);
  append("crossdesk_id", params.crossdeskDeviceId);
  append("rustdesk_id", params.rustdeskDeviceId);
  if (params.syncOnly) url.searchParams.set("sync_only", "1");
  return url.toString();
}

/** Validate exact same-origin using the Origin API when supported, falling back to strict URL parsing. */
export function isTrustedOriginWithFallback(candidate: unknown, expectedOrigin: string): boolean {
  const expected = cleanString(expectedOrigin);
  if (!expected) return false;
  try {
    const OriginApi = (globalThis as { Origin?: OriginConstructorLike }).Origin;
    if (OriginApi && typeof OriginApi.from === "function") {
      let candidateOrigin: { isSameOrigin(other: unknown): boolean };
      try {
        candidateOrigin = OriginApi.from(candidate);
      } catch (err) {
        if (typeof MessageEvent !== "undefined" && candidate instanceof MessageEvent) {
          candidateOrigin = OriginApi.from(candidate.origin);
        } else {
          throw err;
        }
      }
      return candidateOrigin.isSameOrigin(OriginApi.from(expected));
    }
    const raw =
      typeof candidate === "string"
        ? candidate
        : typeof MessageEvent !== "undefined" && candidate instanceof MessageEvent
          ? candidate.origin
          : "";
    if (!raw || raw === "null") return false;
    const candUrl = new URL(raw);
    const expUrl = new URL(expected);
    return candUrl.origin !== "null" && candUrl.origin === expUrl.origin;
  } catch {
    return false;
  }
}

/** Convert a square QR boolean matrix into a compact run-length SVG path. */
export function buildQrSvgPath(data: boolean[][]): string {
  const parts: string[] = [];
  for (let y = 0; y < data.length; y++) {
    const row = data[y];
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x++;
      const width = x - start;
      parts.push(`M${start} ${y}h${width}v1h-${width}z`);
    }
  }
  return parts.join("");
}
