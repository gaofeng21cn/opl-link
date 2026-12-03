import { createSign, createPrivateKey, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect, type ClientHttp2Session } from 'node:http2';
import { z } from 'zod';

export interface APNsConfig {
  teamId?: string;
  keyId?: string;
  privateKey?: string;
  privateKeyPath?: string;
  bundleId?: string;
  sandbox?: boolean;
}

export interface PushRequest {
  apnsToken: string;
  enc: string;
  ct: string;
  v: 1;
  sandbox?: boolean;
}

export interface APNsSendRequest {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: Buffer;
}

export type APNsSender = (request: APNsSendRequest) => Promise<{ status: number }>;

const compactBase64URL = (value: string) => Buffer.from(value, 'base64url').toString('base64url') === value;

export const pushRequestSchema = z.object({
  apnsToken: z.string().regex(/^(?:[0-9a-fA-F]{2}){1,256}$/),
  enc: z.string().regex(/^[A-Za-z0-9_-]{43}$/).refine(compactBase64URL),
  ct: z.string().regex(/^[A-Za-z0-9_-]{22,}$/).refine(compactBase64URL),
  v: z.literal(1),
  sandbox: z.boolean().optional(),
}).strict();

const JWT_LIFETIME_SECONDS = 50 * 60;

function environmentConfig(env: NodeJS.ProcessEnv = process.env): APNsConfig {
  return {
    teamId: env.OPL_APNS_TEAM_ID,
    keyId: env.OPL_APNS_KEY_ID,
    privateKey: env.OPL_APNS_PRIVATE_KEY,
    privateKeyPath: env.OPL_APNS_PRIVATE_KEY_PATH,
    bundleId: env.OPL_APNS_BUNDLE_ID,
    sandbox: env.OPL_APNS_SANDBOX === 'true',
  };
}

export function isPushConfigured(config: APNsConfig = environmentConfig()): boolean {
  return Boolean(config.teamId?.trim() && config.keyId?.trim() &&
    (config.privateKey?.trim() || config.privateKeyPath?.trim()) && config.bundleId?.trim());
}

function signingKey(config: APNsConfig): KeyObject {
  const pem = config.privateKey?.trim() || readFileSync(config.privateKeyPath!, 'utf8');
  const key = createPrivateKey(pem.replace(/\\n/g, '\n'));
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('APNs signing key must be P-256.');
  }
  return key;
}

function jwt(config: APNsConfig, key: KeyObject, now: () => number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: config.keyId })).toString('base64url');
  const issuedAt = Math.floor(now() / 1000);
  const claims = Buffer.from(JSON.stringify({ iss: config.teamId, iat: issuedAt })).toString('base64url');
  const input = `${header}.${claims}`;
  const signer = createSign('SHA256');
  signer.update(input);
  signer.end();
  return `${input}.${signer.sign({ key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

function http2Sender(request: APNsSendRequest): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const session: ClientHttp2Session = connect(`https://${request.host}:443`);
    const fail = () => {
      session.destroy();
      reject(new Error('APNs transport failed.'));
    };
    session.setTimeout(10_000, fail);
    session.once('error', fail);
    const stream = session.request({
      ':method': 'POST', ':path': request.path, ...request.headers,
    });
    let status: number | undefined;
    stream.once('error', fail);
    stream.once('response', headers => { status = headers[':status']; });
    stream.once('end', () => {
      if (status === undefined) { fail(); return; }
      session.close();
      resolve({ status });
    });
    stream.once('close', () => { if (status === undefined) fail(); });
    stream.resume();
    stream.end(request.body);
  });
}

export function createPushForwarder(options: {
  config?: APNsConfig;
  sender?: APNsSender;
  now?: () => number;
} = {}) {
  const config = options.config ?? environmentConfig();
  const ready = isPushConfigured(config);
  const now = options.now ?? Date.now;
  const send = options.sender ?? http2Sender;
  const privateKey = ready ? (() => {
    try { return signingKey(config); }
    catch { throw new Error('Invalid APNs signing configuration.'); }
  })() : undefined;
  let cachedJWT: { value: string; expiresAt: number } | undefined;

  function providerToken() {
    if (!ready || !privateKey) throw new Error('Push is not configured.');
    if (!cachedJWT || cachedJWT.expiresAt <= now()) {
      cachedJWT = { value: jwt(config, privateKey, now), expiresAt: now() + JWT_LIFETIME_SECONDS * 1000 };
    }
    return cachedJWT.value;
  }

  async function forward(request: PushRequest): Promise<number> {
    if (!ready) return 503;
    const token = Buffer.from(request.apnsToken, 'hex').toString('hex');
    const body = {
      aps: {
        alert: { title: 'OPL Link', body: '收到一条加密更新' },
        'mutable-content': 1,
        sound: 'default',
      },
      opl: { v: 1, enc: request.enc, ct: request.ct },
    };
    const encoded = Buffer.from(JSON.stringify(body), 'utf8');
    if (encoded.byteLength > 4096) return 413;
    const host = (request.sandbox ?? config.sandbox) ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
    const result = await send({
      host,
      path: `/3/device/${token}`,
      headers: {
        'apns-push-type': 'alert',
        'apns-topic': config.bundleId!,
        authorization: `bearer ${providerToken()}`,
        'content-type': 'application/json',
      },
      body: encoded,
    });
    return result.status;
  }

  return { isPushConfigured: () => ready, forward };
}
