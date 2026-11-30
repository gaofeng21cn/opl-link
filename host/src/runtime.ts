import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, resolve } from "node:path";
import { LinkError, isRecord } from "./types.js";

export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_, field: unknown) => isRecord(field)
    ? Object.fromEntries(Object.keys(field).sort().map(key => [key, field[key]]))
    : field);
}

export async function findBinary(command: string, env = process.env): Promise<string | undefined> {
  const candidates = isAbsolute(command) || /[/\\]/.test(command)
    ? [resolve(command)]
    : (env.PATH ?? "").split(delimiter).filter(Boolean).map(directory => resolve(directory, command));
  const suffixes = process.platform === "win32" && !/\.\w+$/.test(command)
    ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")
    : [""];
  for (const candidate of candidates) {
    for (const suffix of suffixes) {
      const file = candidate + suffix;
      try {
        if (!(await stat(file)).isFile()) continue;
        await access(file, constants.X_OK);
        return file;
      } catch { /* Continue with the next PATH entry. */ }
    }
  }
}

export async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || (process.platform !== "win32" &&
      (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))) {
    throw new LinkError("link_private_directory_required", "Use an owner-only data directory: " + path);
  }
}

export async function readPrivateJson(path: string, maxBytes = 4 * 1024 * 1024): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes || (process.platform !== "win32" &&
        (info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o600))) {
      throw new LinkError("link_private_file_required", "Invalid private data file");
    }
    return JSON.parse(await file.readFile("utf8"));
  } finally { await file.close(); }
}

/** Reserve state durably before a side effect. Rename publishes a complete snapshot. */
export async function writePrivateJson(path: string, value: unknown): Promise<void> {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally { await file.close(); }
    await rename(temporary, path);
    if (process.platform !== "win32") {
      const directory = await open(dirname(path), "r");
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally { await rm(temporary, { force: true }); }
}

export function errorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === "string" ? error.code : undefined;
}

