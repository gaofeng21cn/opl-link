const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function base64UrlEncode(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64Encode(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64UrlDecode(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function utf8(value: string): Uint8Array {
  return textEncoder.encode(value);
}

export function utf8String(value: Uint8Array): string {
  return textDecoder.decode(value);
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function randomToken(length = 32): string {
  return base64UrlEncode(randomBytes(length));
}

export function randomId(prefix: string): string {
  return `${prefix}-${randomToken(16)}`;
}

export async function sha256Bytes(value: Uint8Array | string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', asBufferSource(typeof value === 'string' ? utf8(value) : value)));
}

export async function sha256Hex(value: Uint8Array | string): Promise<string> {
  return bytesToHex(await sha256Bytes(value));
}

export async function hmacSha256(key: Uint8Array | string, value: Uint8Array | string): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey(
    'raw',
    asBufferSource(typeof key === 'string' ? utf8(key) : key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, asBufferSource(typeof value === 'string' ? utf8(value) : value)));
}

export async function hmacHex(key: string, value: string): Promise<string> {
  return bytesToHex(await hmacSha256(key, value));
}

export async function tokenHash(key: string, token: string): Promise<string> {
  return hmacHex(key, token);
}

export function bytesToHex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = utf8(left);
  const rightBytes = utf8(right);
  const length = Math.max(leftBytes.length, rightBytes.length);
  let difference = leftBytes.length ^ rightBytes.length;
  for (let index = 0; index < length; index += 1) difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  return difference === 0;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(',')}}`;
}

export async function requestDigest(route: string, actor: string, value: unknown): Promise<string> {
  return sha256Hex(`${route}\n${actor}\n${canonicalJson(value)}`);
}

function keyMaterial(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return base64UrlDecode(base64UrlEncode(hexToBytes(trimmed)));
  try {
    const decoded = base64UrlDecode(trimmed);
    if (decoded.length === 32) return decoded;
  } catch {
    // Plain deployment secret: derive a fixed-size AES key below.
  }
  return utf8(trimmed);
}

async function encryptionKey(raw: string): Promise<CryptoKey> {
  const material = keyMaterial(raw);
  const digest = material.length === 32 ? material : await sha256Bytes(material);
  return crypto.subtle.importKey('raw', asBufferSource(digest), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export interface SealedValue {
  ciphertext: string;
  iv: string;
}

export async function sealJson(rawKey: string, value: unknown, aad: string): Promise<SealedValue> {
  const iv = randomBytes(12);
  const key = await encryptionKey(rawKey);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: asBufferSource(iv), additionalData: asBufferSource(utf8(aad)), tagLength: 128 },
    key,
    asBufferSource(utf8(JSON.stringify(value))),
  );
  return { ciphertext: base64UrlEncode(new Uint8Array(encrypted)), iv: base64UrlEncode(iv) };
}

export async function openJson<T>(rawKey: string, sealed: SealedValue, aad: string): Promise<T> {
  const key = await encryptionKey(rawKey);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: asBufferSource(base64UrlDecode(sealed.iv)), additionalData: asBufferSource(utf8(aad)), tagLength: 128 },
    key,
    asBufferSource(base64UrlDecode(sealed.ciphertext)),
  );
  return JSON.parse(utf8String(new Uint8Array(plain))) as T;
}

function hexToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function asBufferSource(value: Uint8Array): BufferSource {
  return value as unknown as BufferSource;
}

export function lengthPrefixed(value: string): string {
  return `${utf8(value).length}:${value}`;
}

export async function authenticationString(pairingId: string, desktopPublicKey: string, iosPublicKey: string): Promise<string> {
  const input = [
    `pair_id=${lengthPrefixed(pairingId)}`,
    `desktop_public_key=${lengthPrefixed(desktopPublicKey)}`,
    `ios_public_key=${lengthPrefixed(iosPublicKey)}`,
  ].join('|');
  const digest = await sha256Bytes(input);
  const number = ((digest[0] ?? 0) * 0x1000000 + (digest[1] ?? 0) * 0x10000 + (digest[2] ?? 0) * 0x100 + (digest[3] ?? 0)) % 1_000_000;
  return `${String(Math.floor(number / 1000)).padStart(3, '0')} ${String(number % 1000).padStart(3, '0')}`;
}

export function validOpaqueId(value: string, max = 256): boolean {
  return value.length > 0 && value.length <= max && /^[A-Za-z0-9._:-]+$/.test(value);
}

export function validPublicKey(value: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  try {
    return base64UrlDecode(value).length === 32;
  } catch {
    return false;
  }
}

export function crockfordCode(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const bytes = randomBytes(12);
  return Array.from(bytes, (value) => alphabet[value & 31]).join('');
}
