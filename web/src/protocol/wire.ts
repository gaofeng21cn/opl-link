import { decodeUTF8 } from "./encoding.ts";

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid wire object");
  return value as Record<string, unknown>;
}

export function integer(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error("Invalid wire integer");
  }
  return value;
}

export function string(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid wire string");
  return value;
}

/** JSON.parse owns grammar. Scan the validated text for duplicate names and bounded depth. */
export function decodeJSON(bytes: Uint8Array): unknown {
  const text = decodeUTF8(bytes);
  const result: unknown = JSON.parse(text);
  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]:]|[^[\]{}:"\s,]+/gy;
  const stack: (Set<string> | undefined)[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "," || char === " " || char === "\t" || char === "\r" || char === "\n") {
      cursor++;
      continue;
    }
    tokens.lastIndex = cursor;
    const token = tokens.exec(text)![0];
    cursor = tokens.lastIndex;
    if (token === "{" || token === "[") {
      stack.push(token === "{" ? new Set() : undefined);
      if (stack.length > 65) throw new Error("Wire JSON is too deeply nested");
    } else if (token === "}" || token === "]") {
      stack.pop();
    } else if (token[0] === '"') {
      const keys = stack.at(-1);
      if (keys) {
        let next = cursor;
        while (" \t\r\n".includes(text[next] ?? ":")) next++;
        if (text[next] === ":") {
          const key: string = JSON.parse(token);
          if (keys.has(key)) throw new Error("Duplicate wire JSON property");
          keys.add(key);
        }
      }
    }
  }
  return result;
}

export function envelope(type: string, payload: unknown, id = crypto.randomUUID()): string {
  return JSON.stringify({ v: 1, id, timestamp: Date.now(), type, payload });
}

export function readEnvelope(bytes: Uint8Array) {
  const value = record(decodeJSON(bytes));
  if (value.v !== 1 || !string(value.id)) throw new Error("Invalid wire envelope");
  integer(value.timestamp, 1);
  return { type: string(value.type), payload: record(value.payload) };
}
