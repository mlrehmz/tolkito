import { lstat, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import type { Request, Result } from "../studio/contracts.ts";
import type { Internal, Outcome } from "./turns.ts";

export interface Store {
  readonly readOnly: boolean;
  execute(request: Request): Promise<Result>;
  internal(request: Internal): Promise<Outcome>;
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
  let readOnly = false;
  let closed = false;
  let failed = false;
  type Work = { request: Request | Internal; resolve(value: Outcome): void };
  const controls: Work[] = [];
  const ordinary: Work[] = [];
  let current: Work | undefined;
  let sequence = 0;
  function dispatch() {
    if (current || failed) return;
    current = controls.shift() ?? ordinary.shift();
    if (current) worker.postMessage({ id: ++sequence, request: current.request });
    else if (closed) worker.postMessage({ close: true });
  }
  let readyResolve: () => void;
  let readyReject: (reason: Error) => void;
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    readyResolve = resolveReady;
    readyReject = rejectReady;
  });
  worker.on(
    "message",
    (message: {
      id?: number;
      result?: Outcome;
      ready?: boolean;
      readOnly?: boolean;
      error?: string;
    }) => {
      if (message.ready) {
        readOnly = !!message.readOnly;
        readyResolve();
      } else if (message.error) readyReject(new Error(message.error));
      else if (message.id !== undefined && message.result) {
        if (message.id !== sequence) return;
        current?.resolve(message.result);
        current = undefined;
        dispatch();
      }
    },
  );
  const fail = () => {
    failed = true;
    readyReject(new Error("Profile storage unavailable"));
    current?.resolve({ kind: "error", code: "unavailable" });
    for (const item of [...controls, ...ordinary])
      item.resolve({ kind: "error", code: "unavailable" });
    ordinary.length = controls.length = 0;
    current = undefined;
  };
  worker.on("error", fail);
  worker.on("exit", fail);
  try {
    await ready;
  } catch (error) {
    await worker.terminate();
    throw error;
  }
  function submit(request: Request | Internal): Promise<Outcome> {
    const control = ["pauseRoom", "stop", "pause", "steer", "cancel", "finish", "publish"].includes(
      request.op,
    );
    const size = ordinary.length + controls.length + Number(!!current);
    if (closed || failed || size >= (control ? 128 : 120)) {
      return Promise.resolve({ kind: "error", code: "unavailable" });
    }
    return new Promise<Outcome>((resolveResult) => {
      (control ? controls : ordinary).push({ request, resolve: resolveResult });
      dispatch();
    });
  }
  return {
    readOnly,
    internal: submit,
    async execute(request) {
      const result = await submit(request);
      if (
        result.kind === "claim" ||
        result.kind === "comparison" ||
        result.kind === "checkpoint" ||
        result.kind === "idle"
      )
        throw new Error("Unexpected internal outcome");
      return result;
    },
    async close() {
      if (closed) return;
      closed = true;
      if (!failed) {
        await new Promise<void>((resolveClose) => {
          worker.once("exit", () => resolveClose());
          dispatch();
        });
      }
      await worker.terminate();
    },
  };
}
