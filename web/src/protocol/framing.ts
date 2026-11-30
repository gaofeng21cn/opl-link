export const CHUNK_BYTES = 48 * 1024;
export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
export const FRAGMENT_TIMEOUT_MS = 30_000;
const HEADER_BYTES = 17;
const MAGIC = Uint8Array.of(68, 83, 72, 70);
const MAX_INFLIGHT = 8;

interface Assembly {
  message: Uint8Array;
  next: number;
  expires: number;
}

export class SecureMessageCodec {
  private nextId = 1;
  private readonly assemblies = new Map<number, Assembly>();

  private readonly now: () => number;

  constructor(now = () => performance.now()) { this.now = now; }

  encode(message: Uint8Array): Uint8Array[] {
    if (message.length > MAX_MESSAGE_BYTES) throw new Error("Secure message too large");
    if (message.length <= CHUNK_BYTES) return [message];
    const id = this.nextId;
    this.nextId = id === 0xffffffff ? 1 : id + 1;
    const total = Math.ceil(message.length / CHUNK_BYTES);
    const frames: Uint8Array[] = [];
    for (let index = 0; index < total; index++) {
      const chunk = message.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES);
      const frame = new Uint8Array(HEADER_BYTES + chunk.length);
      frame.set(MAGIC);
      frame[4] = 1;
      const header = new DataView(frame.buffer);
      header.setUint32(5, id);
      header.setUint16(9, index);
      header.setUint16(11, total);
      header.setUint32(13, message.length);
      frame.set(chunk, HEADER_BYTES);
      frames.push(frame);
    }
    return frames;
  }

  checkTimeout() {
    const now = this.now();
    for (const assembly of this.assemblies.values()) {
      if (now >= assembly.expires) {
        this.clear();
        throw new Error("Secure fragment assembly timed out");
      }
    }
  }

  decode(frame: Uint8Array): Uint8Array | undefined {
    try { return this.accept(frame); }
    catch (error) { this.clear(); throw error; }
  }

  clear() { this.assemblies.clear(); }

  private accept(frame: Uint8Array): Uint8Array | undefined {
    this.checkTimeout();
    if (!MAGIC.every((byte, index) => byte === frame[index])) {
      if (frame.length > CHUNK_BYTES) throw new Error("Secure frame too large");
      return frame;
    }
    if (frame.length < HEADER_BYTES || frame[4] !== 1) throw new Error("Invalid secure fragment header");
    const header = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const id = header.getUint32(5);
    const index = header.getUint16(9);
    const total = header.getUint16(11);
    const size = header.getUint32(13);
    const offset = index * CHUNK_BYTES;
    if (id === 0 || size <= CHUNK_BYTES || size > MAX_MESSAGE_BYTES ||
        total !== Math.ceil(size / CHUNK_BYTES) || index >= total ||
        frame.length - HEADER_BYTES !== Math.min(CHUNK_BYTES, size - offset)) {
      throw new Error("Invalid secure fragment dimensions");
    }
    let assembly = this.assemblies.get(id);
    if (!assembly) {
      if (index !== 0 || this.assemblies.size >= MAX_INFLIGHT) throw new Error("Unexpected secure fragment");
      assembly = { message: new Uint8Array(size), next: 0, expires: this.now() + FRAGMENT_TIMEOUT_MS };
      this.assemblies.set(id, assembly);
    }
    if (assembly.next !== index || assembly.message.length !== size) throw new Error("Invalid secure fragment sequence");
    assembly.message.set(frame.subarray(HEADER_BYTES), offset);
    assembly.next++;
    if (assembly.next !== total) return undefined;
    this.assemblies.delete(id);
    return assembly.message;
  }
}
