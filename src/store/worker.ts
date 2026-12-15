import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { spoken } from "../scripts/index.ts";
import type { Message, Request, Result, Scope } from "../studio/contracts.ts";
import {
  catalog,
  checkpoint,
  fork,
  initializeTimelines,
  lookup,
  restrictInherited,
  revoke,
  selectBranch,
  state,
} from "../timelines/index.ts";
import { compare, merge } from "../timelines/merge.ts";
import { inspectEvaluation, releaseView, restoreOptions } from "./evaluation.ts";
import { interrupt, overview } from "./evolution.ts";
import { clearDerived } from "./memory.ts";
import { scriptState } from "./scripts.ts";
import { type Internal, type Outcome, type TurnCommand, turns } from "./turns.ts";

const dir = String(workerData.dir);
const path = join(dir, "room.sqlite");
let db: DatabaseSync;
let owner: DatabaseSync;
let blocked = false;
let scope: Scope;
let rootScope: Scope;
let lastClaim = "";
let restoreSource: string | undefined;
let restoreScope: string | undefined;

function initialize() {
  if (dir.split("/").some((part) => part.startsWith(".tolkito-staging-")))
    throw new Error("Incomplete backup");
  // A separate SQLite rollback-journal database holds the OS exclusive lease.
  // No PID files or stale lock takeover: SQLite releases it on process loss.
  owner = new DatabaseSync(join(dir, ".owner.sqlite"));
  owner.exec("PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE");
  db = new DatabaseSync(path);
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
  if (version > 1 || version < 0) throw new Error("Incompatible profile schema");
  // Schema 0 is supported only when genuinely empty. Unknown tables are never repaired.
  if (version === 0 && db.prepare("SELECT name FROM sqlite_master WHERE type='table'").get()) {
    db.close();
    throw new Error("Unsupported profile schema; original content preserved");
  }
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON");
  const sqlite = String(db.prepare("SELECT sqlite_version() AS version").get()?.version);
  const [major = 0, minor = 0, patch = 0] = sqlite.split(".").map(Number);
  if (
    major * 1_000_000 + minor * 1_000 + patch < 3_051_003 ||
    db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal" ||
    db.prepare("PRAGMA synchronous").get()?.synchronous !== 2 ||
    db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1 ||
    db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS fts").get()?.fts !== 1
  ) {
    throw new Error("Unsupported SQLite features");
  }
  if (version === 0) {
    scope = {
      project: randomUUID(),
      timeline: randomUUID(),
      room: randomUUID(),
      thread: randomUUID(),
    };
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE projects(id TEXT PRIMARY KEY);
      CREATE TABLE timelines(id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects);
      CREATE TABLE rooms(id TEXT PRIMARY KEY,timeline TEXT NOT NULL REFERENCES timelines);
      CREATE TABLE threads(id TEXT PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms);
      CREATE TABLE events(cursor INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,
        project TEXT NOT NULL REFERENCES projects,timeline TEXT NOT NULL REFERENCES timelines,
        room TEXT NOT NULL REFERENCES rooms,thread TEXT NOT NULL REFERENCES threads,
        actor TEXT NOT NULL,recipients TEXT NOT NULL,type TEXT NOT NULL,payload TEXT,
        command TEXT UNIQUE NOT NULL,links TEXT NOT NULL);
      CREATE TABLE receipts(command TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,event TEXT NOT NULL REFERENCES events(id),cursor INTEGER NOT NULL);
      CREATE TABLE deletions(event TEXT PRIMARY KEY);
      PRAGMA user_version=1;`);
    db.prepare("INSERT INTO projects VALUES(?)").run(scope.project);
    db.prepare("INSERT INTO timelines VALUES(?,?)").run(scope.timeline, scope.project);
    db.prepare("INSERT INTO rooms VALUES(?,?)").run(scope.room, scope.timeline);
    db.prepare("INSERT INTO threads VALUES(?,?)").run(scope.thread, scope.room);
    db.prepare("INSERT INTO metadata VALUES('scope',?)").run(JSON.stringify(scope));
    db.exec("COMMIT");
  } else {
    scope = JSON.parse(
      String(db.prepare("SELECT value FROM metadata WHERE key='scope'").get()?.value),
    );
  }
  rootScope = scope;
  const extension = db
    .prepare("SELECT value FROM metadata WHERE key='timelineSchema'")
    .get()?.value;
  if (extension !== undefined && extension !== "1") throw Error("Unsupported timeline schema");
  const migration = extension === undefined;
  let image: string | undefined;
  if (migration) {
    if (version > 0) {
      image = join(dir, `pre-timelines-${randomUUID()}.sqlite`);
      db.prepare("VACUUM INTO ?").run(image);
      const previous = new DatabaseSync(image);
      try {
        previous.exec("BEGIN IMMEDIATE");
        previous.prepare("INSERT OR REPLACE INTO metadata VALUES('restoreSource',?)").run(dir);
        previous
          .prepare("INSERT OR REPLACE INTO metadata VALUES('restoreScope',?)")
          .run(JSON.stringify(scope));
        previous.prepare("INSERT OR REPLACE INTO metadata VALUES('recoveryHold','true')").run();
        previous.exec("COMMIT");
      } finally {
        previous.close();
      }
    }
    db.exec("BEGIN IMMEDIATE");
  }
  try {
    initializeTimelines(db, scope);
    if (migration) {
      db.prepare("INSERT OR REPLACE INTO main.metadata VALUES('timelineSchema','1')").run();
      db.prepare("INSERT OR REPLACE INTO main.metadata VALUES('timelineUpgradeBackup',?)").run(
        image ?? "",
      );
      db.exec("COMMIT");
    }
  } catch (error) {
    if (migration) db.exec("ROLLBACK");
    throw error;
  }
  const initial = lookup(db, scope.timeline);
  if (!initial) throw Error("Missing root timeline");
  selectBranch(db, initial);
  if (!db.prepare("SELECT 1 FROM forkState LIMIT 1").get()) checkpoint(db, scope, head());
  const source = db.prepare("SELECT value FROM metadata WHERE key='restoreSource'").get()?.value;
  if (source !== undefined) {
    restoreSource = String(source);
    restoreScope = String(
      db.prepare("SELECT value FROM metadata WHERE key='restoreScope'").get()?.value,
    );
    synchronizeDeletions();
    db.prepare("INSERT OR REPLACE INTO metadata VALUES('recoveryHold','true')").run();
  }
  if (!restoreSource) interrupt(db);
  if (!restoreSource)
    for (const branch of catalog(db)) {
      selectBranch(db, branch);
      interrupt(db);
      if (db.prepare("SELECT 1 FROM metadata WHERE key='tasks'").get()) {
        db.exec("BEGIN IMMEDIATE");
        turns(db, branch.scope).recover();
        db.exec("COMMIT");
      }
    }
  const root = lookup(db, rootScope.timeline);
  if (!root) throw Error("Missing root timeline");
  selectBranch(db, root);
}

function head() {
  return Number(db.prepare("SELECT coalesce(max(cursor),0) AS cursor FROM events").get()?.cursor);
}
function sameScope(candidate: Scope) {
  return (
    candidate.project === scope.project &&
    candidate.timeline === scope.timeline &&
    candidate.room === scope.room &&
    candidate.thread === scope.thread
  );
}
function fingerprint(request: Request) {
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}
function sourceDeletions(
  source: string,
  expectedScope: string,
  seen = new Set<string>(),
): string[] {
  const canonical = resolve(source);
  if (canonical === dir || seen.has(canonical)) throw new Error("Invalid restore ancestry");
  seen.add(canonical);
  const sourceDb = new DatabaseSync(join(canonical, "room.sqlite"), { readOnly: true });
  let deleted: string[];
  let ancestor: string | undefined;
  let ancestorScope: string | undefined;
  try {
    sourceDb.exec("PRAGMA foreign_keys=ON; BEGIN");
    if (
      sourceDb.prepare("SELECT value FROM metadata WHERE key='scope'").get()?.value !==
      expectedScope
    ) {
      throw new Error("Restore source identity changed");
    }
    const parent = sourceDb
      .prepare("SELECT value FROM metadata WHERE key='restoreSource'")
      .get()?.value;
    if (parent !== undefined) {
      ancestor = String(parent);
      ancestorScope = String(
        sourceDb.prepare("SELECT value FROM metadata WHERE key='restoreScope'").get()?.value,
      );
    }
    deleted = sourceDb
      .prepare("SELECT event FROM deletions")
      .all()
      .map((row) => String(row.event));
    sourceDb.exec("COMMIT");
  } finally {
    sourceDb.close();
  }
  if (ancestor) deleted.push(...sourceDeletions(ancestor, ancestorScope ?? "", seen));
  return deleted;
}
// Called inside the transaction that makes a deletion visible.
function redactMessage(event: string) {
  db.prepare("UPDATE main.events SET payload=NULL WHERE id=?").run(event);
  db.prepare("UPDATE receipts SET fingerprint='' WHERE event=?").run(event);
  db.prepare("INSERT OR IGNORE INTO deletions VALUES(?)").run(event);
}
function synchronizeDeletions() {
  if (!restoreSource) return;
  const deleted = sourceDeletions(restoreSource, restoreScope ?? "");
  if (!deleted.length) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    const visible = db.prepare(
      "SELECT 1 FROM events WHERE id=? AND type='message' AND payload IS NOT NULL",
    );
    for (const id of deleted) {
      // Only this image's visible notes need a notification. The redaction and
      // its new cursor must commit together for connected and returning readers.
      if (!visible.get(id)) continue;
      redactMessage(id);
      db.prepare(`INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links)
       VALUES(?,?,?,?,?,'system','[]','deleted',NULL,?,?)`).run(
        randomUUID(),
        scope.project,
        scope.timeline,
        scope.room,
        scope.thread,
        randomUUID(),
        JSON.stringify([{ type: "deletes", event: id }]),
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
function acceptMerge(request: Extract<Request, { op: "merge" }>): Result {
  const event = randomUUID();
  if (!merge(db, scope, request, event)) return { kind: "error", code: "conflict" };
  const cursor = Number(
    db
      .prepare(
        "INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links) VALUES(?,?,?,?,?,'creator','[]','script',NULL,?,?)",
      )
      .run(
        event,
        scope.project,
        scope.timeline,
        scope.room,
        scope.thread,
        request.id,
        JSON.stringify({ trigger: "merge" }),
      ).lastInsertRowid,
  );
  return { kind: "receipt", event, cursor };
}
function withdraw(request: Extract<Request, { op: "revokeTimeline" }>): Result {
  const before = catalog(db).map((b) => ({
    id: b.scope.timeline,
    tasks: JSON.parse(state(db, b.scope.timeline, "tasks") ?? "[]") as { id: string }[],
    studies: JSON.parse(state(db, b.scope.timeline, "experiments") ?? '{"studies":[]}').studies as {
      id: string;
    }[],
  }));
  if (!revoke(db, scope, request.source)) return { kind: "error", code: "denied" };
  const event = randomUUID();
  const cursor = Number(
    db
      .prepare(
        "INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links) VALUES(?,?,?,?,?,'creator','[]','withdrawal',NULL,?,'{}')",
      )
      .run(event, scope.project, scope.timeline, scope.room, scope.thread, request.id)
      .lastInsertRowid,
  );
  for (const branch of catalog(db)) {
    const raw = state(db, branch.scope.timeline, "script");
    if (!raw) continue;
    const saved = JSON.parse(raw);
    const notification = branch.scope.timeline === scope.timeline ? event : randomUUID();
    if (notification !== event)
      db.prepare(
        "INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links) VALUES(?,?,?,?,?,'system','[]','withdrawal',NULL,?,?)",
      ).run(
        notification,
        branch.scope.project,
        branch.scope.timeline,
        branch.scope.room,
        branch.scope.thread,
        randomUUID(),
        JSON.stringify({ trigger: "source withdrawn" }),
      );
    saved.event = notification;
    if (branch.parent)
      db.prepare("UPDATE branchData SET value=? WHERE branch=? AND key='script'").run(
        JSON.stringify(saved),
        branch.scope.timeline,
      );
    else
      db.prepare("UPDATE main.metadata SET value=? WHERE key='script'").run(JSON.stringify(saved));
  }
  const removed = before.map((b) => {
    const remaining: { id: string; afterStop?: string }[] = JSON.parse(
      state(db, b.id, "tasks") ?? "[]",
    );
    const lab = JSON.parse(state(db, b.id, "experiments") ?? '{"studies":[]}');
    return {
      tasks: b.tasks.filter(
        (task) => !remaining.some((item) => item.id === task.id && item.afterStop !== "stale"),
      ),
      studies: b.studies.filter(
        (study) => !lab.studies.some((item: { id: string }) => item.id === study.id),
      ),
    };
  });
  return {
    kind: "receipt",
    event,
    cursor,
    stoppedTasks: removed.flatMap((b) => b.tasks.map((t) => t.id)),
    stoppedStudies: removed.flatMap((b) => b.studies.map((t) => t.id)),
  };
}
function command(
  request:
    | TurnCommand
    | Extract<Request, { op: "fork" | "merge" | "revokeTimeline" }>
    | Extract<Request, { op: "post" | "delete" }>,
): Result {
  if (
    request.op === "delete" ||
    ((request.op === "post" || request.op === "send") && request.revisionOf)
  ) {
    const id = request.op === "delete" ? request.event : request.revisionOf;
    if (
      !db
        .prepare("SELECT 1 FROM main.events WHERE id=? AND timeline=?")
        .get(id ?? "", scope.timeline)
    )
      return { kind: "error", code: "denied" };
  }
  const old = db
    .prepare("SELECT fingerprint,event,cursor FROM receipts WHERE command=?")
    .get(request.id);
  if (old) {
    // A revoked command must not reveal whether a guessed payload matches.
    if (
      !db
        .prepare(
          "SELECT 1 FROM main.events WHERE id=? AND (timeline=? OR (type='fork' AND timeline IN (SELECT id FROM branches WHERE parent=? AND revoked=0)))",
        )
        .get(String(old.event), scope.timeline, scope.timeline)
    )
      return { kind: "error", code: "denied" };
    if (!old.fingerprint) return { kind: "error", code: "denied" };
    if (old.fingerprint !== fingerprint(request)) return { kind: "error", code: "conflict" };
    return { kind: "receipt", event: String(old.event), cursor: Number(old.cursor) };
  }
  if ((request.op === "send" || request.op === "post") && request.revisionOf) {
    const original = db
      .prepare(
        "SELECT 1 FROM events WHERE id=? AND actor='creator' AND type=? AND project=? AND timeline=? AND room=? AND thread=? AND payload IS NOT NULL",
      )
      .get(
        request.revisionOf,
        request.op === "post" ? "message" : "queued",
        scope.project,
        scope.timeline,
        scope.room,
        scope.thread,
      );
    if (!original) return { kind: "error", code: "denied" };
  }
  const currentHead = head();
  if (request.expected !== currentHead) {
    // An unseen suffix of this attempt's text cannot invalidate a stop.
    const control =
      request.op === "stop" ||
      request.op === "pause" ||
      request.op === "cancel" ||
      request.op === "steer";
    if (
      !control ||
      request.expected > currentHead ||
      db
        .prepare(
          "SELECT 1 FROM events WHERE cursor>? AND (type!='batch' OR json_extract(links,'$.task') IS NOT ?) LIMIT 1",
        )
        .get(request.expected, request.task)
    )
      return { kind: "error", code: "conflict" };
  }
  if (request.op === "delete") {
    const target = db
      .prepare("SELECT id FROM events WHERE id=? AND type='message' AND payload IS NOT NULL")
      .get(request.event);
    if (!target) return { kind: "error", code: "denied" };
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    if (request.op !== "post" && request.op !== "delete") {
      const result: Result =
        request.op === "fork"
          ? fork(db, request)
          : request.op === "revokeTimeline"
            ? withdraw(request)
            : request.op === "merge"
              ? acceptMerge(request)
              : turns(db, scope).command(request);
      // Count actual queued work inside the transaction. Mentions can fan out
      // without explicit recipients, and a status response takes no queue slot.
      if (result.kind === "receipt" && (request.op === "send" || request.op === "direct")) {
        const queued = db
          .prepare(`
          SELECT sum(json_array_length(value)) AS count FROM (
            SELECT value FROM main.metadata WHERE key='tasks'
            UNION ALL SELECT value FROM branchData WHERE key='tasks'
          )`)
          .get();
        if (Number(queued?.count) > 128) {
          db.exec("ROLLBACK");
          return { kind: "error", code: "unavailable" };
        }
      }
      if (result.kind === "receipt")
        db.prepare("INSERT INTO receipts VALUES(?,?,?,?)").run(
          request.id,
          fingerprint(request),
          result.event,
          result.cursor,
        );
      if (result.kind === "receipt" && request.op === "direct" && request.action.kind === "brief")
        db.prepare("INSERT OR IGNORE INTO projectAllowance VALUES(1,?,0)").run(
          request.action.limit,
        );
      if (
        result.kind === "receipt" &&
        ["direct", "memory", "script", "evaluate", "merge"].includes(request.op)
      )
        checkpoint(db, scope, head());
      db.exec(result.kind === "receipt" ? "COMMIT" : "ROLLBACK");
      return result;
    }
    const event = randomUUID();
    if (request.op === "delete") {
      redactMessage(request.event);
    }
    const inserted = db
      .prepare(`INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links)
      VALUES(?,?,?,?,?,'creator','[]',?,?,?,?)`)
      .run(
        event,
        scope.project,
        scope.timeline,
        scope.room,
        scope.thread,
        request.op === "post" ? "message" : "deleted",
        request.op === "post" ? request.text : null,
        request.id,
        request.op === "post"
          ? JSON.stringify(request.revisionOf ? { revisionOf: request.revisionOf } : [])
          : JSON.stringify([{ type: "deletes", event: request.event }]),
      );
    const cursor = Number(inserted.lastInsertRowid);
    db.prepare("INSERT INTO receipts VALUES(?,?,?,?)").run(
      request.id,
      fingerprint(request),
      event,
      cursor,
    );
    db.exec("COMMIT");
    return { kind: "receipt", event, cursor };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
// Prepare a private, closed SQLite image. A hard link publishes only a complete
// database and refuses to overwrite any file created by a racing profile owner.
async function createBackup(destination: string): Promise<Result> {
  const staging = await mkdtemp(join(dirname(destination), ".tolkito-staging-"));
  const file = join(staging, "room.sqlite");
  try {
    await backup(db, file);
    const image = new DatabaseSync(file);
    try {
      image.exec(
        "PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE",
      );
      const put = image.prepare("INSERT OR REPLACE INTO metadata VALUES(?,?)");
      image.exec("DELETE FROM metadata WHERE key='experiments'");
      clearDerived(image);
      image.exec("DELETE FROM metadata WHERE key='memory'");
      put.run("restoreSource", dir);
      put.run("restoreScope", JSON.stringify(scope));
      put.run("recoveryHold", "true");
      image.exec("COMMIT");
    } finally {
      image.close();
    }
    try {
      await mkdir(destination, { mode: 0o700 });
      await link(file, join(destination, "room.sqlite"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        return { kind: "error", code: "conflict" };
      throw error;
    }
    return { kind: "backup" };
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}
async function execute(request: Request | Internal): Promise<Outcome> {
  if (
    blocked &&
    request.op !== "feed" &&
    request.op !== "read" &&
    request.op !== "open" &&
    request.op !== "preview"
  )
    return { kind: "error", code: "unavailable" };
  try {
    if (restoreSource) {
      const sourceDb = new DatabaseSync(join(restoreSource, "room.sqlite"), { readOnly: true });
      try {
        const revoked = sourceDb.prepare("SELECT id,parent FROM branches WHERE revoked=1").all();
        if (revoked.some((row) => lookup(db, String(row.id)))) {
          db.exec("BEGIN IMMEDIATE");
          try {
            for (const row of revoked) {
              const parent = lookup(db, String(row.parent));
              if (parent) revoke(db, parent.scope, String(row.id));
            }
            db.exec("COMMIT");
          } catch (error) {
            db.exec("ROLLBACK");
            throw error;
          }
        }
      } finally {
        sourceDb.close();
      }
    }
    let routed: string | undefined;
    if ("attempt" in request || request.op === "checkpoint" || request.op === "settle") {
      routed = catalog(db).find((b) => {
        if ("attempt" in request)
          return JSON.parse(state(db, b.scope.timeline, "tasks") ?? "[]").some(
            (t: { attempt?: string }) => t.attempt === request.attempt,
          );
        return JSON.parse(
          state(db, b.scope.timeline, "experiments") ?? '{"studies":[]}',
        ).studies.some((s: { id: string }) => s.id === request.id);
      })?.scope.timeline;
      if (!routed) return { kind: "idle" };
    }
    const id =
      routed ??
      (request.op === "open"
        ? request.timeline
        : "scope" in request
          ? request.scope.timeline
          : undefined);
    const selected = lookup(db, id ?? rootScope.timeline);
    if (!selected) return { kind: "error", code: "denied" };
    scope = selected.scope;
    selectBranch(db, selected);
    restrictInherited(db, selected);
    synchronizeDeletions();
    if (request.op === "open") return { kind: "room", scope, cursor: head() };
    if (request.op === "capabilities") {
      const settings = db
        .prepare("SELECT value FROM main.metadata WHERE key='layout'")
        .get()?.value;
      return {
        kind: "capabilities",
        writer: false,
        ...(typeof settings === "string" ? { settings } : {}),
      };
    }
    if (request.op === "layout") {
      if (restoreSource) return { kind: "error", code: "denied" };
      db.prepare("INSERT OR REPLACE INTO main.metadata VALUES('layout',?)").run(request.settings);
      return { kind: "layout" };
    }
    if (restoreSource && request.op !== "read" && request.op !== "feed" && request.op !== "export")
      return { kind: "error", code: "denied" };
    if (
      request.op === "checkpoint" ||
      request.op === "settle" ||
      request.op === "claim" ||
      request.op === "publish" ||
      request.op === "finish"
    ) {
      db.exec("BEGIN IMMEDIATE");
      try {
        let result: Outcome = { kind: "idle" };
        if (request.op === "claim") {
          const branches = catalog(db);
          const occupied = branches.some(
            (b) =>
              JSON.parse(state(db, b.scope.timeline, "tasks") ?? "[]").some(
                (t: { state: string }) => ["running", "stopping", "uncertain"].includes(t.state),
              ) ||
              JSON.parse(
                state(db, b.scope.timeline, "experiments") ?? '{"studies":[]}',
              ).studies.some(
                (s: { claimed?: boolean; status?: string }) => s.claimed && s.status === "running",
              ),
          );
          if (!occupied) {
            const start =
              (branches.findIndex((b) => b.scope.timeline === lastClaim) + 1) % branches.length;
            for (let n = 0; n < branches.length; n++) {
              const b = branches[(start + n) % branches.length];
              if (!b) continue;
              scope = b.scope;
              selectBranch(db, b);
              restrictInherited(db, b);
              result = turns(db, scope).internal(request);
              if (result.kind !== "idle") {
                if (result.kind === "claim")
                  db.prepare("UPDATE projectAllowance SET used=used+1 WHERE id=1").run();
                lastClaim = b.scope.timeline;
                break;
              }
            }
          }
        } else result = turns(db, scope).internal(request);
        checkpoint(db, scope, head());
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    if (request.op === "backup") {
      // Backup reads the live database. Only the destination is being written.
      try {
        return await createBackup(resolve(request.destination));
      } catch {
        return { kind: "error", code: "unavailable" };
      }
    }
    if (!sameScope(request.scope)) return { kind: "error", code: "denied" };
    if (request.op === "timelines") return { kind: "timelines", items: catalog(db) };
    if (request.op === "compare") return compare(db, scope, request.source);
    if (request.op === "experiments") return { kind: "experiments", view: overview(db, scope) };
    if (request.op === "export") {
      const saved = scriptState(db);
      const text = saved && spoken(saved.view, request.revision);
      return text === undefined
        ? { kind: "error", code: "denied" }
        : { kind: "export", text, revision: request.revision };
    }
    if (request.op === "feed") return turns(db, scope).feed(request.after, head());
    if (request.op === "evaluation") return inspectEvaluation(db, scope, request.id);
    if (request.op === "releases") return { kind: "releases", view: releaseView(db, scope) };
    if (request.op === "restorePreview") {
      const view = restoreOptions(db, scope, request.role, request.version, request.components);
      return view ? { kind: "restorePreview", view } : { kind: "error", code: "denied" };
    }
    if ("id" in request) return command(request);
    if (request.op === "preview") {
      if (
        !db
          .prepare("SELECT id FROM events WHERE id=? AND type='message' AND payload IS NOT NULL")
          .get(request.event)
      ) {
        return { kind: "error", code: "denied" };
      }
      return { kind: "impact", event: request.event, activeCopies: 1, backupRetention: "possible" };
    }
    const cursor = head();
    const rows = db
      .prepare(`SELECT id,cursor,actor,payload FROM events
      WHERE type='message' AND payload IS NOT NULL AND cursor<? ORDER BY cursor DESC LIMIT ?`)
      .all(request.before ?? cursor + 1, request.limit ?? 50)
      .reverse();
    const messages: Message[] = rows.map((row) => ({
      event: String(row.id),
      cursor: Number(row.cursor),
      sender: String(row.actor),
      text: String(row.payload),
    }));
    return { kind: "page", cursor, messages };
  } catch {
    blocked = true;
    return { kind: "error", code: "unavailable" };
  }
}

try {
  initialize();
  parentPort?.postMessage({ ready: true, readOnly: !!restoreSource });
  let queue = Promise.resolve();
  parentPort?.on(
    "message",
    (message: { id: number; request: Request | Internal; close?: boolean }) => {
      queue = queue.then(async () => {
        if (message.close) {
          db.close();
          owner.close();
          parentPort?.close();
          return;
        }
        parentPort?.postMessage({ id: message.id, result: await execute(message.request) });
      });
    },
  );
} catch {
  parentPort?.postMessage({ error: "Profile schema or storage unavailable" });
  parentPort?.close();
}
