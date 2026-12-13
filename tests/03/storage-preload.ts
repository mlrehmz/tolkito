// Disposable-process fault injector. Production code never imports this module.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const original = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql: string) {
  const dir = process.env.ROOM_FAULT_DIR;
  if (dir && sql === "COMMIT" && existsSync(join(dir, "armed"))) {
    writeFileSync(join(dir, "barrier"), "before commit");
    if (process.env.ROOM_FAULT_MODE === "full") throw new Error("SQLITE_FULL");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  return original.call(this, sql);
};
