import type { Action, Signal } from "./contract.ts";
import { openEngine } from "./engine.ts";
import { acknowledge, apply, inspect, recover } from "./store.ts";

function send(signal: Signal) {
  if (!process.send) throw Error("Requires a scenario driver");
  process.send(signal);
}

/** Keep IPC alive until the parent has observed this exact fault point. */
function crash(): Promise<never> {
  process.on("message", () => {});
  send({ kind: "barrier" });
  return new Promise(() => {});
}

async function run(path: string, steps: Action[]) {
  const db = recover(path);
  let loseAck = false;
  const engine = await openEngine(path, async (task, attempt) => {
    send({ kind: "request", task, attempt });
    if (loseAck) await crash();
  });
  let failed = false;
  for (const step of steps) {
    if (step.op === "read") {
      send({ kind: "snapshot", view: inspect(db, failed, step.after, step.limit) });
      continue;
    }
    if (step.op === "crash") return crash();
    if (failed) continue;
    if (step.op === "unavailable") {
      db.exec("PRAGMA query_only=ON");
      continue;
    }
    try {
      db.exec("BEGIN IMMEDIATE");
      const intent = apply(db, step);
      if ("fault" in step && step.fault === "before") return crash();
      db.exec("COMMIT");
      if ("fault" in step && step.fault === "after") return crash();
      if (intent) {
        loseAck = step.op === "submit" && !!step.loseAck;
        await engine.dispatch(intent.task, intent.attempt);
        acknowledge(db, intent.attempt);
      }
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      // SQLITE_READONLY is the deliberate storage fault. Surface every unexpected error.
      if (!(error instanceof Error && "errcode" in error && error.errcode === 8)) throw error;
      failed = true;
    }
  }
  await engine.close();
  db.close();
  process.disconnect();
}
process.once("message", (steps: Action[]) => {
  const path = process.argv[2];
  if (!path) throw Error("Missing disposable profile");
  return run(path, steps);
});
