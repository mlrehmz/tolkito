import { DatabaseSync } from "node:sqlite";
import type { Action, Snapshot } from "./contract.ts";

type Mutation = Exclude<Action, { op: "read" | "crash" | "unavailable" }>;
type Intent = { task: string; attempt: number };

/** One disposable profile, owned by the current child until it exits. */
export function recover(path: string) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON");
  const version = String(db.prepare("SELECT sqlite_version() AS version").get()?.version);
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  if (
    major * 1000000 + minor * 1000 + patch < 3051003 ||
    db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal" ||
    db.prepare("PRAGMA synchronous").get()?.synchronous !== 2 ||
    db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1 ||
    db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS fts").get()?.fts !== 1
  ) {
    throw Error("Unsupported SQLite build or storage mode");
  }
  db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY, task TEXT NOT NULL, status TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS batches(attempt INTEGER REFERENCES attempts, seq INTEGER, text TEXT, PRIMARY KEY(attempt,seq));
 CREATE TABLE IF NOT EXISTS receipts(task TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS queue(task TEXT PRIMARY KEY,state TEXT,held INTEGER DEFAULT 0, dependency INTEGER REFERENCES attempts);
 CREATE TABLE IF NOT EXISTS retries(original INTEGER PRIMARY KEY REFERENCES attempts);
 CREATE TABLE IF NOT EXISTS results(attempt INTEGER PRIMARY KEY REFERENCES attempts);
 CREATE TABLE IF NOT EXISTS corrections(attempt INTEGER REFERENCES attempts, text TEXT);
 UPDATE queue SET held=1;
 UPDATE attempts SET status='uncertain' WHERE status='intent';
 UPDATE attempts SET status='interrupted' WHERE status IN ('running','stopping');
 COMMIT;`);
  return db;
}

function busy(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM attempts WHERE status IN ('intent','running','stopping')").get();
}

function claim(db: DatabaseSync, task: string, dependency?: number): Intent | undefined {
  if (
    busy(db) ||
    (dependency !== undefined &&
      !db.prepare("SELECT 1 FROM results WHERE attempt=?").get(dependency))
  ) {
    db.prepare("INSERT INTO queue(task,state,dependency) VALUES(?,'queued',?)").run(
      task,
      dependency ?? null,
    );
    return;
  }
  const result = db.prepare("INSERT INTO attempts(task,status) VALUES(?,'intent')").run(task);
  return { task, attempt: Number(result.lastInsertRowid) };
}

function authorize(
  db: DatabaseSync,
  step: Extract<Mutation, { op: "authorize" | "acceptDuplicateRisk" }>,
) {
  const risk = step.op === "acceptDuplicateRisk";
  const row = risk
    ? db
        .prepare(`SELECT task FROM attempts WHERE status='uncertain' AND id=?
 AND NOT EXISTS(SELECT 1 FROM retries WHERE original=attempts.id)`)
        .get(step.attempt)
    : db
        .prepare(
          "UPDATE attempts SET status='released' WHERE id=? AND status='interrupted' RETURNING task",
        )
        .get(step.attempt);
  if (!row) return;
  if (risk) db.prepare("INSERT INTO retries VALUES(?)").run(step.attempt);
  return claim(db, String(row.task));
}

/** Apply inside a single writer transaction. Returned requests are still unsent. */
export function apply(db: DatabaseSync, step: Mutation): Intent | undefined {
  switch (step.op) {
    case "submit": {
      const fresh = db
        .prepare("INSERT INTO receipts VALUES(?) ON CONFLICT DO NOTHING")
        .run(step.task).changes;
      if (fresh) return claim(db, step.task, step.dependsOn);
      return;
    }
    case "batch":
      db.prepare(`INSERT INTO batches SELECT id,?,? FROM attempts
 WHERE id=? AND status='running'
 AND ?=1+(SELECT coalesce(max(seq),0) FROM batches WHERE attempt=attempts.id)`).run(
        step.seq,
        step.text,
        step.attempt,
        step.seq,
      );
      return;
    case "complete": {
      const changed = db
        .prepare("UPDATE attempts SET status='completed' WHERE id=? AND status='running'")
        .run(step.attempt);
      db.prepare("UPDATE attempts SET status='interrupted' WHERE id=? AND status='stopping'").run(
        step.attempt,
      );
      if (changed.changes) db.prepare("INSERT INTO results VALUES(?)").run(step.attempt);
      return;
    }
    case "steer": {
      const changed = db
        .prepare("UPDATE attempts SET status='stopping' WHERE id=? AND status='running'")
        .run(step.attempt);
      if (changed.changes) {
        db.prepare("UPDATE queue SET state='stale' WHERE dependency=?").run(step.attempt);
        db.prepare("INSERT INTO corrections VALUES(?,?)").run(step.attempt, step.text);
      }
      return;
    }
    case "acceptDuplicateRisk":
    case "authorize":
      return authorize(db, step);
    case "stop":
      db.prepare("UPDATE queue SET state=? WHERE task=? AND state='queued'").run(
        step.state,
        step.task,
      );
      return;
    case "recover":
      db.exec("UPDATE queue SET held=0 WHERE state='queued'");
      return;
    case "idle": {
      if (busy(db)) return;
      const next = db
        .prepare(
          "SELECT task FROM queue WHERE state='queued' AND held=0 AND (dependency IS NULL OR dependency IN (SELECT attempt FROM results)) ORDER BY rowid LIMIT 1",
        )
        .get();
      if (!next) return;
      const task = String(next.task);
      db.prepare("DELETE FROM queue WHERE task=?").run(task);
      return claim(db, task);
    }
  }
}

export function acknowledge(db: DatabaseSync, attempt: number) {
  db.prepare("UPDATE attempts SET status='running' WHERE id=? AND status='intent'").run(attempt);
}

export function inspect(db: DatabaseSync, failed: boolean, after = 0, limit = 64): Snapshot {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 64 ||
    !Number.isSafeInteger(after) ||
    after < 0
  )
    throw Error("Invalid replay window");
  const rows = db
    .prepare("SELECT rowid,text FROM batches WHERE rowid>? ORDER BY rowid LIMIT ?")
    .all(after, limit);
  const tasks = (state: string) =>
    db
      .prepare("SELECT task FROM queue WHERE state=? ORDER BY rowid")
      .all(state)
      .map((row) => String(row.task));
  return {
    partialAttempts: db
      .prepare(`SELECT DISTINCT attempt FROM batches JOIN attempts ON attempts.id=batches.attempt
 WHERE status IN ('stopping','interrupted','released') ORDER BY attempt`)
      .all()
      .map((row) => Number(row.attempt)),
    blocked: failed,
    error: failed ? "storage" : null,
    cursor: Number(rows.at(-1)?.rowid ?? after),
    transcript: rows.map((row) => String(row.text)),
    corrections: db
      .prepare("SELECT text FROM corrections ORDER BY rowid")
      .all()
      .map((row) => String(row.text)),
    uncertain: db
      .prepare("SELECT id FROM attempts WHERE status='uncertain' ORDER BY id")
      .all()
      .map((row) => Number(row.id)),
    results: db
      .prepare("SELECT attempt FROM results ORDER BY attempt")
      .all()
      .map((row) => Number(row.attempt)),
    paused: tasks("paused"),
    cancelled: tasks("cancelled"),
    stale: tasks("stale"),
    queued: tasks("queued"),
    held: db
      .prepare(`SELECT task FROM attempts WHERE status='interrupted'
 UNION ALL SELECT task FROM queue WHERE held=1 AND state='queued'`)
      .all()
      .map((row) => String(row.task)),
  };
}
