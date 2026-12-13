// Disposable child only. Stop at the transaction boundary before any worker notification.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const original = DatabaseSync.prototype.exec;
let commits = 0;
DatabaseSync.prototype.exec = function (sql: string) {
  if (sql !== "COMMIT" || ++commits !== Number(process.env.CUT)) return original.call(this, sql);
  if (process.env.MODE === "after") original.call(this, sql);
  writeFileSync(join(process.env.PROFILE ?? "", "barrier"), "");
  if (process.env.MODE === "full") throw new Error("SQLITE_FULL");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};
