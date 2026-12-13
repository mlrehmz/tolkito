import { lstat, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import type { Request, Result } from "../studio/contracts.ts";

export interface Store {
  execute(request: Request): Promise<Result>;
  close(): Promise<void>;
}

/** Own one local profile. Synchronous SQLite calls never run on the service loop. */
export async function openStore(directory: string): Promise<Store> {
  try {
    return await openProfile(directory);
  } catch {
    throw new Error("Profile schema or storage unavailable");
  }
}

async function openProfile(directory: string): Promise<Store> {
  const dir = resolve(directory);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const profile = await lstat(dir);
  if (
    !profile.isDirectory() ||
    profile.isSymbolicLink() ||
    (profile.mode & 0o077) !== 0 ||
    (process.getuid && profile.uid !== process.getuid())
  ) {
    throw new Error("Profile directory must be private and owned by the current user");
  }
  const worker = new Worker(
    new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url),
    { workerData: { dir } },
  );
  let closed = false;
  let failed = false;
  let sequence = 0;
  const pending = new Map<number, { resolve(value: Result): void }>();
  let readyResolve: () => void;
  let readyReject: (reason: Error) => void;
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    readyResolve = resolveReady;
    readyReject = rejectReady;
  });
  worker.on(
    "message",
    (message: { id?: number; result?: Result; ready?: boolean; error?: string }) => {
      if (message.ready) readyResolve();
      else if (message.error) readyReject(new Error(message.error));
      else if (message.id !== undefined && message.result) {
        pending.get(message.id)?.resolve(message.result);
        pending.delete(message.id);
      }
    },
  );
  const fail = () => {
    failed = true;
    readyReject(new Error("Profile storage unavailable"));
    for (const item of pending.values()) item.resolve({ kind: "error", code: "unavailable" });
    pending.clear();
  };
  worker.on("error", fail);
  worker.on("exit", fail);
  try {
    await ready;
  } catch (error) {
    await worker.terminate();
    throw error;
  }
  return {
    execute(request) {
      if (closed || failed || pending.size >= 128) {
        return Promise.resolve({ kind: "error", code: "unavailable" });
      }
      return new Promise<Result>((resolveResult) => {
        const id = ++sequence;
        pending.set(id, { resolve: resolveResult });
        worker.postMessage({ id, request });
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      if (!failed) {
        await new Promise<void>((resolveClose) => {
          worker.once("exit", () => resolveClose());
          worker.postMessage({ close: true });
        });
      }
      await worker.terminate();
    },
  };
}
