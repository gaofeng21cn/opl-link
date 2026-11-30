import { chacha20poly1305 } from "@noble/ciphers/chacha";
import { x25519 } from "@noble/curves/ed25519";
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { concatBytes, randomBytes, utf8 } from "./encoding.ts";

export const NOISE_MAX_FRAME = 65535;
const TAG_BYTES = 16;
const MAX_NONCE = (1n << 64n) - 1n;
const SUITE = utf8("Noise_IK_25519_ChaChaPoly_SHA256");

export function noisePrologue(connectionId: string, hostDeviceId: string, clientDeviceId: string) {
  for (const id of [connectionId, hostDeviceId, clientDeviceId]) {
    if (!id || id.includes("\0") || utf8(id).length > 128) throw new Error("Invalid Noise peer context");
  }
  return utf8("DSH-REMOTE\0v=1\0connection=" + connectionId + "\0host=" + hostDeviceId + "\0client=" + clientDeviceId);
}

function derive(chainingKey: Uint8Array, input: Uint8Array): [Uint8Array, Uint8Array] {
  const prk = hmac(sha256, chainingKey, input);
  try {
    const first = hmac(sha256, prk, Uint8Array.of(1));
    return [first, hmac(sha256, prk, concatBytes(first, Uint8Array.of(2)))];
  } finally { prk.fill(0); }
}

class Cipher {
  private nonce = 0n;
  private readonly key: Uint8Array;
  constructor(key: Uint8Array) { this.key = key; }

  apply(input: Uint8Array, decrypt: boolean, aad?: Uint8Array): Uint8Array {
    if (this.nonce === MAX_NONCE) throw new Error("Noise nonce exhausted");
    const nonce = new Uint8Array(12);
    new DataView(nonce.buffer).setBigUint64(4, this.nonce, true);
    const aead = chacha20poly1305(this.key, nonce, aad);
    const result = decrypt ? aead.decrypt(input) : aead.encrypt(input);
    this.nonce++;
    return result;
  }

  destroy() { this.key.fill(0); }
}

export interface NoiseInitiatorOptions {
  privateKey: Uint8Array;
  remoteKey: Uint8Array;
  prologue: Uint8Array;
  ephemeralKey?: Uint8Array;
}

export class NoiseInitiator {
  private staticKey: Uint8Array;
  private ephemeral: Uint8Array;
  private readonly remoteKey: Uint8Array;
  private chainingKey: Uint8Array;
  private hash: Uint8Array;
  private handshake?: Cipher;
  private sender?: Cipher;
  private receiver?: Cipher;
  private state: "initial" | "awaiting" | "ready" | "closed" = "initial";

  constructor(options: NoiseInitiatorOptions) {
    if (options.privateKey.length !== 32 || options.remoteKey.length !== 32 ||
        (options.ephemeralKey && options.ephemeralKey.length !== 32)) throw new Error("Invalid Noise key");
    this.staticKey = options.privateKey.slice();
    this.remoteKey = options.remoteKey.slice();
    this.ephemeral = options.ephemeralKey?.slice() ?? randomBytes(32);
    const initial = new Uint8Array(32);
    initial.set(SUITE);
    this.chainingKey = initial.slice();
    this.hash = initial;
    this.mixHash(options.prologue);
    this.mixHash(this.remoteKey);
  }

  get complete() { return this.state === "ready"; }

  writeHandshake(payload: Uint8Array = new Uint8Array()): Uint8Array {
    try {
      if (this.state !== "initial" || payload.length + 96 > NOISE_MAX_FRAME) throw new Error("Invalid Noise IK first message");
      const ephemeral = x25519.getPublicKey(this.ephemeral);
      this.mixHash(ephemeral);
      this.mixDH(this.ephemeral, this.remoteKey); // es
      const encryptedStatic = this.handshakeMessage(x25519.getPublicKey(this.staticKey), false);
      this.mixDH(this.staticKey, this.remoteKey); // ss
      const encryptedPayload = this.handshakeMessage(payload, false);
      this.state = "awaiting";
      return concatBytes(ephemeral, encryptedStatic, encryptedPayload);
    } catch (error) { this.destroy(); throw error; }
  }

  readHandshake(message: Uint8Array): Uint8Array {
    try {
      if (this.state !== "awaiting" || message.length < 48 || message.length > NOISE_MAX_FRAME) {
        throw new Error("Invalid Noise IK second message");
      }
      const ephemeral = message.subarray(0, 32);
      this.mixHash(ephemeral);
      this.mixDH(this.ephemeral, ephemeral); // ee
      this.mixDH(this.staticKey, ephemeral); // se
      const payload = this.handshakeMessage(message.subarray(32), true);
      const [send, receive] = derive(this.chainingKey, new Uint8Array());
      this.sender = new Cipher(send);
      this.receiver = new Cipher(receive);
      this.clearHandshake();
      this.state = "ready";
      return payload;
    } catch (error) { this.destroy(); throw error; }
  }

  encrypt(plaintext: Uint8Array) { return this.transport(plaintext, false); }
  decrypt(ciphertext: Uint8Array) { return this.transport(ciphertext, true); }

  destroy() {
    this.state = "closed";
    this.clearHandshake();
    this.sender?.destroy();
    this.receiver?.destroy();
    this.sender = this.receiver = undefined;
  }

  private transport(input: Uint8Array, decrypt: boolean) {
    try {
      const cipher = decrypt ? this.receiver : this.sender;
      if (!cipher || (decrypt ? input.length < TAG_BYTES || input.length > NOISE_MAX_FRAME : input.length + TAG_BYTES > NOISE_MAX_FRAME)) {
        throw new Error("Invalid Noise transport frame");
      }
      return cipher.apply(input, decrypt);
    } catch (error) { this.destroy(); throw error; }
  }

  private mixHash(bytes: Uint8Array) { this.hash = sha256(concatBytes(this.hash, bytes)); }

  private mixDH(privateKey: Uint8Array, publicKey: Uint8Array) {
    const secret = x25519.getSharedSecret(privateKey, publicKey);
    try {
      const [next, key] = derive(this.chainingKey, secret);
      this.chainingKey.fill(0);
      this.chainingKey = next;
      this.handshake?.destroy();
      this.handshake = new Cipher(key);
    } finally { secret.fill(0); }
  }

  private handshakeMessage(input: Uint8Array, decrypt: boolean) {
    const output = this.handshake!.apply(input, decrypt, this.hash);
    this.mixHash(decrypt ? input : output);
    return output;
  }

  private clearHandshake() {
    this.staticKey.fill(0);
    this.ephemeral.fill(0);
    this.chainingKey.fill(0);
    this.hash.fill(0);
    this.handshake?.destroy();
    this.handshake = undefined;
  }
}
