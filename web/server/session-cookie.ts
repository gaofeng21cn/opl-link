import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const OIDC_TX_TTL_MS = 10 * 60 * 1000;
const MAX_COOKIE_BYTES = 3800;
const SECURE_NAME = "__Host-opl_link_session";
const LOCAL_NAME = "opl_link_session";
const SECURE_OIDC_TX_NAME = "__Host-opl_link_oidc_tx";
const LOCAL_OIDC_TX_NAME = "opl_link_oidc_tx";

export interface Session {
  actorId: string;
  email: string;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken?: string;
  grantToken: string;
  grantExpiresAt: number;
  relayOrigin: string;
  accountScope?: string;
  issuedAt: number;
  expiresAt: number;
}

export interface OidcTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  returnTo: string;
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

  private sealValue(aad: string, payload: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
  }

  private openValue(aad: string, value: string): unknown {
    const encrypted = Buffer.from(value, "base64url");
    if (encrypted.length < 29 || encrypted.toString("base64url") !== value) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", this.key, encrypted.subarray(0, 12));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(encrypted.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString("utf8"));
  }

  private extractSingleCookie(req: IncomingMessage, name: string): string | undefined {
    const values = (req.headers.cookie ?? "")
      .split(";")
      .map(value => value.trim())
      .filter(value => value.startsWith(name + "="));
    if (values.length !== 1 || values[0].length > MAX_COOKIE_BYTES) return undefined;
    return values[0].slice(name.length + 1);
  }

  read(req: IncomingMessage, secure: boolean): Session | undefined {
    const name = secure ? SECURE_NAME : LOCAL_NAME;
    const raw = this.extractSingleCookie(req, name);
    if (!raw) return undefined;
    try {
      const decoded = this.openValue(name + ":v2", raw);
      if (!Array.isArray(decoded)) return undefined;
      const [
        actorId,
        email,
        accessToken,
        accessTokenExpiresAt,
        refreshToken,
        grant,
        grantExpiresAt,
        relayOrigin,
        issuedAt,
        expiresAt,
        accountScope,
      ] = decoded;
      if (
        ![actorId, email, accessToken, relayOrigin].every(value => typeof value === "string" && value) ||
        (refreshToken !== null && (typeof refreshToken !== "string" || !refreshToken)) ||
        (grant !== null && (typeof grant !== "string" || !grant)) ||
        ![accessTokenExpiresAt, grantExpiresAt, issuedAt, expiresAt].every(Number.isSafeInteger) ||
        issuedAt > Date.now() + 30_000 ||
        expiresAt <= Date.now() ||
        expiresAt - issuedAt > SESSION_TTL_MS ||
        (accountScope !== undefined && typeof accountScope !== "string")
      ) {
        return undefined;
      }
      return {
        actorId,
        email,
        accessToken,
        accessTokenExpiresAt,
        ...(refreshToken ? { refreshToken } : {}),
        grantToken: grant ?? accessToken,
        grantExpiresAt,
        relayOrigin,
        issuedAt,
        expiresAt,
        ...(accountScope !== undefined ? { accountScope } : {}),
      };
    } catch {
      return undefined;
    }
  }

  write(res: ServerResponse, secure: boolean, session: Session, extraCookies: string[] = []) {
    const name = secure ? SECURE_NAME : LOCAL_NAME;
    const {
      actorId,
      email,
      accessToken,
      accessTokenExpiresAt,
      refreshToken,
      grantToken,
      grantExpiresAt,
      relayOrigin,
      issuedAt,
      expiresAt,
      accountScope,
    } = session;
    const data: unknown[] = [
      actorId,
      email,
      accessToken,
      accessTokenExpiresAt,
      refreshToken ?? null,
      grantToken === accessToken ? null : grantToken,
      grantExpiresAt,
      relayOrigin,
      issuedAt,
      expiresAt,
    ];
    if (accountScope !== undefined) data.push(accountScope);
    const value = this.sealValue(name + ":v2", data);
    const cookie = this.cookie(name, value, Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)), secure);
    if (Buffer.byteLength(cookie) > MAX_COOKIE_BYTES) throw new Error("Encrypted session exceeds cookie budget");
    res.setHeader("Set-Cookie", extraCookies.length ? [...extraCookies, cookie] : cookie);
  }

  clear(res: ServerResponse, secure: boolean) {
    res.setHeader(
      "Set-Cookie",
      secure
        ? [
            this.cookie(SECURE_NAME, "", 0, true),
            this.cookie(LOCAL_NAME, "", 0, true),
            this.cookie(SECURE_OIDC_TX_NAME, "", 0, true),
            this.cookie(LOCAL_OIDC_TX_NAME, "", 0, true),
          ]
        : [this.cookie(LOCAL_NAME, "", 0, false), this.cookie(LOCAL_OIDC_TX_NAME, "", 0, false)],
    );
  }

  writeOidcTx(res: ServerResponse, secure: boolean, tx: OidcTransaction) {
    const name = secure ? SECURE_OIDC_TX_NAME : LOCAL_OIDC_TX_NAME;
    const value = this.sealValue(name + ":oidc:v1", [
      tx.state,
      tx.nonce,
      tx.codeVerifier,
      tx.redirectUri,
      tx.returnTo,
      tx.expiresAt,
    ]);
    const age = Math.max(1, Math.floor((tx.expiresAt - Date.now()) / 1000));
    const cookie = this.cookie(name, value, age, secure);
    if (Buffer.byteLength(cookie) > MAX_COOKIE_BYTES) throw new Error("OIDC transaction exceeds cookie budget");
    res.setHeader("Set-Cookie", cookie);
  }

  readOidcTx(req: IncomingMessage, secure: boolean): OidcTransaction | undefined {
    const name = secure ? SECURE_OIDC_TX_NAME : LOCAL_OIDC_TX_NAME;
    const raw = this.extractSingleCookie(req, name);
    if (!raw) return undefined;
    try {
      const decoded = this.openValue(name + ":oidc:v1", raw);
      if (!Array.isArray(decoded) || decoded.length !== 6) return undefined;
      const [state, nonce, codeVerifier, redirectUri, returnTo, expiresAt] = decoded;
      if (
        ![state, nonce, codeVerifier, redirectUri, returnTo].every(v => typeof v === "string" && v) ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= Date.now()
      ) {
        return undefined;
      }
      return { state, nonce, codeVerifier, redirectUri, returnTo, expiresAt };
    } catch {
      return undefined;
    }
  }

  clearOidcTxCookies(secure: boolean): string[] {
    return secure
      ? [this.cookie(SECURE_OIDC_TX_NAME, "", 0, true), this.cookie(LOCAL_OIDC_TX_NAME, "", 0, true)]
      : [this.cookie(LOCAL_OIDC_TX_NAME, "", 0, false)];
  }

  private cookie(name: string, value: string, age: number, secure: boolean) {
    return name + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + age + (secure ? "; Secure" : "");
  }
}
