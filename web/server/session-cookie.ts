import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_COOKIE_BYTES = 3800;
const SECURE_NAME = "__Host-opl_link_session";
const LOCAL_NAME = "opl_link_session";

export interface Session {
  actorId: string;
  email: string;
  gatewayAccessToken: string;
  grantToken: string;
  grantExpiresAt: number;
  relayOrigin: string;
  accountScope?: string;
  issuedAt: number;
  expiresAt: number;
}

export function sessionSecret(value: string | undefined, production: boolean): Buffer {
  if (!value) {
    if (production) throw new Error("OPL_WEB_SESSION_SECRET is required in production");
    return randomBytes(32);
  }
  const hex = /^(?:[a-f0-9]{2}){32,}$/i.test(value);
  const decoded = Buffer.from(value, "base64");
  const canonical = value === decoded.toString("base64") || value === decoded.toString("base64url");
  const key = hex ? Buffer.from(value, "hex") : canonical && decoded.length >= 32 ? decoded : Buffer.from(value, "utf8");
  if (key.length < 32) throw new Error("OPL_WEB_SESSION_SECRET must contain at least 32 bytes");
  return createHash("sha256").update(key).digest();
}

export class SessionCookies {
  constructor(private readonly key: Buffer) {}

  read(req: IncomingMessage, secure: boolean): Session | undefined {
    const name = secure ? SECURE_NAME : LOCAL_NAME;
    const values = (req.headers.cookie ?? "").split(";").map(value => value.trim()).filter(value => value.startsWith(name + "="));
    if (values.length !== 1 || values[0].length > MAX_COOKIE_BYTES) return;
    try {
      const value = values[0].slice(name.length + 1);
      const encrypted = Buffer.from(value, "base64url");
      if (encrypted.length < 29 || encrypted.toString("base64url") !== value) return;
      const decipher = createDecipheriv("aes-256-gcm", this.key, encrypted.subarray(0, 12));
      decipher.setAAD(Buffer.from(name + ":v1"));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      const decoded = JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString("utf8"));
      const [actorId, email, gatewayAccessToken, grant, grantExpiresAt, relayOrigin, issuedAt, expiresAt, accountScope] = decoded;
      if (!Array.isArray(decoded) || ![actorId, email, gatewayAccessToken, relayOrigin].every(value => typeof value === "string" && value) ||
          (grant !== null && (typeof grant !== "string" || !grant)) ||
          ![grantExpiresAt, issuedAt, expiresAt].every(Number.isSafeInteger) ||
          issuedAt > Date.now() + 30_000 || expiresAt <= Date.now() || expiresAt - issuedAt > SESSION_TTL_MS ||
          (accountScope !== undefined && typeof accountScope !== "string")) return;
      return { actorId, email, gatewayAccessToken, grantToken: grant ?? gatewayAccessToken, grantExpiresAt,
        relayOrigin, issuedAt, expiresAt, accountScope };
    } catch { return undefined; }
  }

  write(res: ServerResponse, secure: boolean, session: Session) {
    const name = secure ? SECURE_NAME : LOCAL_NAME;
    const { actorId, email, gatewayAccessToken, grantToken, grantExpiresAt, relayOrigin, issuedAt, expiresAt, accountScope } = session;
    // The legacy grant is the Gateway token. Encode the shared value only once.
    const data = [actorId, email, gatewayAccessToken, grantToken === gatewayAccessToken ? null : grantToken,
      grantExpiresAt, relayOrigin, issuedAt, expiresAt];
    if (accountScope !== undefined) data.push(accountScope);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(name + ":v1"));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
    const value = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
    const cookie = this.cookie(name, value, Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)), secure);
    if (Buffer.byteLength(cookie) > MAX_COOKIE_BYTES) throw new Error("Encrypted session exceeds cookie budget");
    res.setHeader("Set-Cookie", cookie);
  }

  clear(res: ServerResponse, secure: boolean) {
    res.setHeader("Set-Cookie", secure
      ? [this.cookie(SECURE_NAME, "", 0, true), this.cookie(LOCAL_NAME, "", 0, true)]
      : this.cookie(LOCAL_NAME, "", 0, false));
  }

  private cookie(name: string, value: string, age: number, secure: boolean) {
    return name + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + age + (secure ? "; Secure" : "");
  }
}
