import type { DesktopInfo } from "./types.ts";

export interface RustDeskServerFields {
  host?: string;
  relay?: string;
  api?: string;
  key?: string;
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

/** Build the standard RustDesk / Ferry QR configuration string. */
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
