import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

/**
 * Read selected local evidence without granting approval or transfer permission.
 * Callers must authorize the selection and recheck access before every use.
 */
export function readReference(root: string, relative: string): { text: string; hash: string } {
  const parts = relative.split("/");
  if (
    !relative ||
    isAbsolute(relative) ||
    relative.includes("\0") ||
    parts.some((part) => part === "..") ||
    parts.every((part) => !part || part === ".")
  )
    throw new Error("Invalid reference path");
  const directories: number[] = [];
  const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let file: number | undefined;
  try {
    let directory = openSync(resolve(root), directoryFlags);
    directories.push(directory);
    const selected = parts.filter((part) => part && part !== ".");
    for (const part of selected.slice(0, -1)) {
      // Pin each parent so a concurrent directory replacement cannot redirect the next open.
      directory = openSync(`/proc/self/fd/${directory}/${part}`, directoryFlags);
      directories.push(directory);
    }
    file = openSync(
      `/proc/self/fd/${directory}/${selected.at(-1)}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    if (!fstatSync(file).isFile()) throw new Error("Not a regular reference file");
    const buffer = Buffer.alloc(16_001);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(file, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > 16_000) throw new Error("Reference exceeds 16000 bytes");
    const bytes = buffer.subarray(0, length);
    if (bytes.includes(0)) throw new Error("Reference contains NUL");
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new Error("Reference is not valid UTF-8");
    }
    return { text, hash: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    if (file !== undefined) closeSync(file);
    for (const directory of directories.reverse()) closeSync(directory);
  }
}
