import type { ServerResponse } from "node:http";

export function securityHeaders(res: ServerResponse, relayOrigin: string, api: boolean, extraScriptSrc?: string) {
  const websocket = new URL(relayOrigin);
  websocket.protocol = websocket.protocol === "https:" ? "wss:" : "ws:";
  const scriptSrc = extraScriptSrc ? `script-src 'self' ${extraScriptSrc}` : "script-src 'self'";
  res.setHeader("Content-Security-Policy", [
    "default-src 'self'", scriptSrc, "style-src 'self'", "object-src 'none'",
    "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
    "connect-src 'self' " + relayOrigin + " " + websocket.origin,
  ].join("; "));
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  if (api) {
    res.setHeader("Vary", "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site");
    res.setHeader("Cache-Control", "no-store");
  }
}
