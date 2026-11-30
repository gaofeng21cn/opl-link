import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { base64, decodeUTF8, unbase64, unbase64url, utf8 } from "../src/protocol/encoding.ts";
import { CHUNK_BYTES, FRAGMENT_TIMEOUT_MS, MAX_MESSAGE_BYTES, SecureMessageCodec } from "../src/protocol/framing.ts";
import { SSEParser } from "../src/protocol/link-api.ts";
import { NOISE_MAX_FRAME, NoiseInitiator, noisePrologue } from "../src/protocol/noise.ts";
import { decodeJSON } from "../src/protocol/wire.ts";

const { vectors: [vector] } = JSON.parse(readFileSync(
  new URL("../../Tests/LinkCoreTests/Fixtures/noise-ik.json", import.meta.url), "utf8",
));
const { message1, message2 } = vector.handshake;

function initiator() {
  const { connectionId, hostDeviceId, clientDeviceId } = vector.prologue;
  const prologue = noisePrologue(connectionId, hostDeviceId, clientDeviceId);
  assert.deepEqual(prologue, unbase64url(vector.prologue.bytes));
  return new NoiseInitiator({
    privateKey: unbase64url(vector.staticKeys.initiator.privateKey),
    remoteKey: unbase64url(vector.staticKeys.responder.publicKey),
    prologue, ephemeralKey: unbase64url(vector.ephemeralPrivateKeys.initiator),
  });
}

function handshake(channel = initiator()) {
  assert.deepEqual(channel.writeHandshake(unbase64url(message1.payload)), unbase64url(message1.message));
  assert.deepEqual(channel.readHandshake(unbase64url(message2.message)), unbase64url(message2.payload));
  assert.equal(channel.complete, true);
  return channel;
}

test("native Swift Noise IK fixture matches every handshake and transport byte", () => {
  const channel = handshake();
  for (const entry of vector.transport) {
    const plaintext = unbase64url(entry.plaintext);
    const ciphertext = unbase64url(entry.ciphertext);
    if (entry.sender === "initiator") assert.deepEqual(channel.encrypt(plaintext), ciphertext);
    else assert.deepEqual(channel.decrypt(ciphertext), plaintext);
  }
});

test("Noise poisons both directions after authentication or size failure", () => {
  const channel = handshake();
  assert.equal(channel.encrypt(new Uint8Array(NOISE_MAX_FRAME - 16)).length, NOISE_MAX_FRAME);
  const encrypted = unbase64url(vector.transport.find(entry => entry.sender === "responder").ciphertext);
  const tampered = encrypted.slice();
  tampered[0] ^= 1;
  assert.throws(() => channel.decrypt(tampered));
  assert.equal(channel.complete, false);
  assert.throws(() => channel.decrypt(encrypted));
  assert.throws(() => channel.encrypt(utf8("closed")));
  const oversized = handshake();
  assert.throws(() => oversized.encrypt(new Uint8Array(NOISE_MAX_FRAME - 15)));
  assert.equal(oversized.complete, false);
  const badHandshake = initiator();
  badHandshake.writeHandshake();
  assert.throws(() => badHandshake.readHandshake(new Uint8Array(NOISE_MAX_FRAME + 1)));
  assert.throws(() => badHandshake.readHandshake(unbase64url(message2.message)));
});

test("RFC base64 and wire JSON reject alternate encodings", () => {
  const bytes = Uint8Array.of(1, 2);
  assert.equal(base64(bytes), "AQI=");
  assert.deepEqual(unbase64("AQI="), bytes);
  assert.deepEqual(unbase64url("AQI"), bytes);
  for (const value of ["AR", "AQI=", "AQ+", "A", ""]) assert.throws(() => unbase64url(value));
  for (const value of ["AQI", "AQJ=", "AQI=\n", "AQI=="]) assert.throws(() => unbase64(value));
  assert.throws(() => decodeUTF8(Uint8Array.of(255)));
  for (const text of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '[1,]', '{"a":NaN}']) {
    assert.throws(() => decodeJSON(utf8(text)));
  }
  assert.deepEqual(decodeJSON(utf8('{"x":["测试",{"y":true}]}')), { x: ["测试", { y: true }] });
});

test("DSHF matches the Swift byte vector including the version and big-endian fields", () => {
  const bytes = Uint8Array.from({ length: 512 * 1024 }, (_, i) => i % 251);
  const codec = new SecureMessageCodec();
  const frames = codec.encode(bytes);
  assert.deepEqual([...frames[0].subarray(0, 17)], [68, 83, 72, 70, 1, 0, 0, 0, 1, 0, 0, 0, 11, 0, 8, 0, 0]);
  for (const frame of frames.slice(0, -1)) assert.equal(codec.decode(frame), undefined);
  assert.deepEqual(codec.decode(frames.at(-1)!), bytes);
  const plain = new Uint8Array(CHUNK_BYTES);
  assert.equal(codec.decode(codec.encode(plain)[0]), plain);
  assert.throws(() => codec.encode(new Uint8Array(MAX_MESSAGE_BYTES + 1)));
});

test("DSHF bounds inflight messages, timeout, length, replay and order", () => {
  const sender = new SecureMessageCodec();
  const [first, last] = sender.encode(new Uint8Array(CHUNK_BYTES + 1));
  const codec = new SecureMessageCodec();
  assert.throws(() => codec.decode(last));
  assert.throws(() => codec.decode(first.subarray(0, -1)));
  assert.equal(codec.decode(first), undefined);
  assert.throws(() => codec.decode(first));
  for (let i = 0; i < 8; i++) assert.equal(codec.decode(sender.encode(new Uint8Array(CHUNK_BYTES + 1))[0]), undefined);
  assert.throws(() => codec.decode(sender.encode(new Uint8Array(CHUNK_BYTES + 1))[0]));
  let now = 0;
  const expiring = new SecureMessageCodec(() => now);
  expiring.decode(first);
  now = FRAGMENT_TIMEOUT_MS;
  assert.throws(() => expiring.decode(last), /timed out/);
});

test("SSE preserves blank delimiters, split UTF-8, LF and CRLF", () => {
  const parser = new SSEParser();
  const bytes = utf8(': comment\r\ndata: {"method":"变化",\r\ndata: "params":{}}\r\n\r\ndata: {"method":"finished","params":{}}\n\n');
  const output = Array.from(bytes).flatMap(byte => [...parser.push(Uint8Array.of(byte))]);
  parser.finish();
  assert.deepEqual(output, [{ method: "变化", params: {} }, { method: "finished", params: {} }]);
});
