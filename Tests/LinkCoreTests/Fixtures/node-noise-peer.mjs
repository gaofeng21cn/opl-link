// Test peer uses the exact DSH Remote Noise engine, never a second state machine.
// Install @lukeburns/clatterjs@1.0.0 in a temporary directory and pass its root
// as OPL_NOISE_NODE_MODULE_ROOT. Only public test payloads cross these pipes.
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
const { NqHandshake, noiseIk, chachaPoly, sha256H } = await import(pathToFileURL(process.env.OPL_NOISE_NODE_MODULE_ROOT + '/node_modules/@lukeburns/clatterjs/dist/index.js'));
const b = value => new Uint8Array(Buffer.from(value, 'base64url'));
const encoded = value => Buffer.from(value).toString('base64url');
let handshake, transport;
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.op === 'init') {
    handshake = new NqHandshake(noiseIk(), { initiator: false, prologue: b(request.prologue), s: {secretKey: b(request.privateKey), publicKey: b(request.publicKey)}, cipher: chachaPoly, hash: sha256H, rng: randomBytes });
    const payload = new Uint8Array(65535);
    const count = handshake.readMessage(b(request.message), payload);
    if (encoded(handshake.getRemoteStatic()) !== request.remotePublicKey) throw new Error('pin mismatch');
    const response = new Uint8Array(handshake.getNextMessageOverhead());
    const length = handshake.writeMessage(new Uint8Array(), response);
    transport = handshake.finalize();
    console.log(JSON.stringify({message: encoded(response.slice(0,length)), payload: encoded(payload.slice(0,count))}));
  } else if (request.op === 'exchange') {
    const decoded = transport.receiveVec(b(request.ciphertext));
    const reply = transport.sendVec(b(request.reply));
    console.log(JSON.stringify({plaintext: encoded(decoded), ciphertext: encoded(reply)}));
  } else if (request.op === 'end') { break; }
}
