import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Action, Signal, Snapshot } from "./contract.ts";

/** Each run owns a new process. The external ledger outlives every crash. */
export function scenario(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tolkito-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const requests: Extract<Signal, { kind: "request" }>[] = [];
  async function run(...steps: Action[]) {
    const views: Snapshot[] = [];
    const child = fork(new URL("./child.ts", import.meta.url), [join(dir, "lab.sqlite")], {
      execArgv: ["--experimental-strip-types"],
      timeout: 30000,
      env: { HOME: dir, TOLKITO_ENGINE: process.env.TOLKITO_ENGINE ?? "core" },
    });
    await new Promise<void>((resolve, reject) => {
      let stopped = false;
      child.on("message", (signal: Signal) => {
        if (signal.kind === "request") requests.push(signal);
        if (signal.kind === "snapshot") views.push(signal.view);
        if (signal.kind === "barrier") stopped = child.kill("SIGKILL");
      });
      child.once("error", reject);
      child.once("close", (code, signal) => {
        const expected = steps.some(
          (s) =>
            s.op === "crash" ||
            (s.op === "submit" && s.loseAck) ||
            ("fault" in s && s.fault !== undefined),
        );
        if (expected ? stopped && signal === "SIGKILL" : code === 0 && !stopped) resolve();
        else reject(Error(`unexpected exit ${code}/${signal}, expected crash=${expected}`));
      });
      child.send(steps);
    });
    return views;
  }
  return { run, requests };
}
