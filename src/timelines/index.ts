// Catalog lookup and scoped projections run on the serialized SQLite worker.
import type { Scope } from "../studio/contracts.ts";
export type Timeline = {
  name: string;
  scope: Scope;
  cursor: number;
  parent?: string;
  cutoff?: number;
};

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Request, Result } from "../studio/contracts.ts";
import { withdrawOutput } from "./withdraw-output.ts";

type Branch = Timeline & { born: number };
export function catalog(db: DatabaseSync): Branch[] {
  return db
    .prepare(
      `SELECT b.*,coalesce((SELECT max(cursor) FROM main.events WHERE timeline=b.id),0) AS head FROM branches b WHERE revoked=0 ORDER BY born`,
    )
    .all()
    .map((r) => ({
      scope: JSON.parse(String(r.scope)),
      name: String(r.name),
      cursor: Number(r.head),
      born: Number(r.born),
      ...(r.parent ? { parent: String(r.parent), cutoff: Number(r.cutoff) } : {}),
    }));
}
export function lookup(db: DatabaseSync, id: string) {
  return catalog(db).find((b) => b.scope.timeline === id);
}
export function state(db: DatabaseSync, id: string, key: string) {
  const branch = lookup(db, id);
  if (!branch) return;
  const row = branch.parent
    ? db.prepare("SELECT value FROM branchData WHERE branch=? AND key=?").get(id, key)
    : db.prepare("SELECT value FROM main.metadata WHERE key=?").get(key);
  return row ? String(row.value) : undefined;
}
export function initializeTimelines(db: DatabaseSync, root: Scope) {
  db.exec(`CREATE TABLE IF NOT EXISTS branches(id TEXT PRIMARY KEY,scope TEXT UNIQUE,name TEXT,parent TEXT,cutoff INTEGER,born INTEGER,revoked INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS projectAllowance(id INTEGER PRIMARY KEY CHECK(id=1),cap INTEGER,used INTEGER);
 CREATE TABLE IF NOT EXISTS forkState(branch TEXT,cursor INTEGER,key TEXT,value TEXT,PRIMARY KEY(branch,cursor,key));
 CREATE TABLE IF NOT EXISTS branchData(branch TEXT,key TEXT,value TEXT,PRIMARY KEY(branch,key));
 CREATE TABLE IF NOT EXISTS branchRedactions(cursor INTEGER,branch TEXT,PRIMARY KEY(cursor,branch));
 CREATE TEMP TABLE visible(id TEXT PRIMARY KEY,stop INTEGER);
 CREATE TEMP TABLE active(id TEXT,room TEXT,thread TEXT);
 CREATE TEMP VIEW events AS SELECT e.cursor,e.id,e.project,a.id AS timeline,a.room,a.thread,e.actor,e.recipients,e.type,
 CASE WHEN e.timeline<>a.id AND EXISTS (
   SELECT 1 FROM branchRedactions r JOIN visible owner ON owner.id=r.branch WHERE r.cursor=e.cursor
 ) THEN NULL ELSE e.payload END AS payload,e.command,
 CASE WHEN e.timeline<>a.id AND EXISTS (
   SELECT 1 FROM branchRedactions r JOIN visible owner ON owner.id=r.branch WHERE r.cursor=e.cursor
 ) THEN json_remove(e.links,'$.generation','$.direction') ELSE e.links END AS links
 FROM main.events e JOIN visible v ON v.id=e.timeline AND e.cursor<=v.stop CROSS JOIN active a;`);
  db.prepare(
    "INSERT OR IGNORE INTO branches(id,scope,name,born) VALUES(?,?,'Main',(SELECT coalesce(max(cursor),0) FROM main.events))",
  ).run(root.timeline, JSON.stringify(root));
}
export function selectBranch(db: DatabaseSync, b: Branch) {
  const current = db.prepare("SELECT id FROM active").get()?.id;
  if (current === b.scope.timeline) return;
  db.exec("DELETE FROM active; DELETE FROM visible; DROP VIEW IF EXISTS temp.metadata");
  db.prepare("INSERT INTO active VALUES(?,?,?)").run(
    b.scope.timeline,
    b.scope.room,
    b.scope.thread,
  );
  let node: Branch | undefined = b,
    stop = Number.MAX_SAFE_INTEGER;
  while (node) {
    db.prepare("INSERT INTO visible VALUES(?,?)").run(node.scope.timeline, stop);
    if (!node.parent) break;
    stop = Math.min(stop, node.cutoff ?? 0);
    node = lookup(db, node.parent);
    if (!node) throw Error("Broken ancestry");
  }
  if (b.parent)
    db.exec(`CREATE TEMP VIEW metadata AS SELECT key,value FROM branchData WHERE branch=(SELECT id FROM active);
 CREATE TEMP TRIGGER saveBranch INSTEAD OF INSERT ON metadata BEGIN
 INSERT OR REPLACE INTO branchData VALUES((SELECT id FROM active),NEW.key,NEW.value); END;
 CREATE TEMP TRIGGER updateBranch INSTEAD OF UPDATE ON metadata BEGIN
 UPDATE branchData SET value=NEW.value WHERE branch=(SELECT id FROM active) AND key=OLD.key; END;`);
}
export function fork(db: DatabaseSync, request: Extract<Request, { op: "fork" }>): Result {
  const { scope, name, cutoff } = request;
  const parent = lookup(db, scope.timeline);
  if (
    !parent ||
    catalog(db).length >= 32 ||
    cutoff < parent.born ||
    (cutoff && !db.prepare("SELECT 1 FROM events WHERE cursor=?").get(cutoff))
  )
    return { kind: "error", code: "denied" };
  const timeline = randomUUID(),
    room = randomUUID(),
    thread = randomUUID();
  const child = { project: scope.project, timeline, room, thread };
  db.prepare("INSERT INTO timelines VALUES(?,?)").run(timeline, scope.project);
  db.prepare("INSERT INTO rooms VALUES(?,?)").run(room, timeline);
  db.prepare("INSERT INTO threads VALUES(?,?)").run(thread, room);
  const cursor = Number(
    db
      .prepare(`INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links)
 VALUES(?,?,?,?,?,'creator','[]','fork',NULL,?,'{}')`)
      .run(timeline, scope.project, timeline, room, thread, request.id).lastInsertRowid,
  );
  db.prepare("INSERT INTO branches(id,scope,name,parent,cutoff,born) VALUES(?,?,?,?,?,?)").run(
    timeline,
    JSON.stringify(child),
    name,
    scope.timeline,
    cutoff,
    cursor,
  );
  inherit(db, scope, child, cutoff, cursor);
  return { kind: "receipt", event: timeline, cursor };
}

import { pin, roles } from "../agents/index.ts";
import { apply } from "../direction/index.ts";
import type { ScriptView } from "../scripts/types.ts";
import { selection } from "../store/evaluation.ts";
import { clearDerived, memoryView } from "../store/memory.ts";
import type { Task } from "../store/turns.ts";

export function checkpoint(db: DatabaseSync, scope: Scope, cursor: number) {
  const statement = db.prepare("INSERT OR REPLACE INTO forkState VALUES(?,?,?,?)");
  const put = {
    run: (branch: string, at: number, key: string, value: string) => {
      const previous = db
        .prepare(
          "SELECT value FROM forkState WHERE branch=? AND key=? ORDER BY cursor DESC LIMIT 1",
        )
        .get(branch, key);
      if (previous?.value !== value) statement.run(branch, at, key, value);
    },
  };
  for (const key of ["memory", "script", "direction"]) {
    const raw = db.prepare("SELECT value FROM metadata WHERE key=?").get(key)?.value;
    if (typeof raw === "string") put.run(scope.timeline, cursor, key, raw);
  }
  put.run(
    scope.timeline,
    cursor,
    "roles",
    JSON.stringify(roles.map((r) => selection(db, scope, r))),
  );
}
function inherit(db: DatabaseSync, parent: Scope, child: Scope, cutoff: number, cursor: number) {
  const get = (key: string) =>
    db
      .prepare(
        "SELECT value FROM forkState WHERE branch=? AND cursor<=? AND key=? ORDER BY cursor DESC LIMIT 1",
      )
      .get(parent.timeline, cutoff, key)?.value;
  const save = (key: string, value: unknown) =>
    db
      .prepare("INSERT INTO branchData VALUES(?,?,?)")
      .run(child.timeline, key, JSON.stringify(value));
  const raw = get("memory");
  if (raw) {
    const memory: ReturnType<typeof memoryView> = JSON.parse(String(raw));
    delete memory.files;
    const now = memoryView(db);
    memory.view.optOut ||= now.view.optOut;
    memory.view.followUp = false;
    memory.view.sources = memory.view.sources.filter(
      (s) =>
        !s.localOnly &&
        !(memory.view.optOut && s.kind === "taste") &&
        now.view.sources.some((c) => c.id === s.id),
    );
    for (const source of memory.view.sources) source.scope = JSON.stringify(child);
    save("memory", memory);
  }
  const script = get("script");
  if (script) {
    const saved: { event: string; view: ScriptView } = JSON.parse(String(script));
    saved.view.proposals = saved.view.proposals.filter((p) => p.status === "accepted");
    saved.view.approved = [];
    save("script", saved);
  }
  const direction = get("direction");
  if (direction) {
    const { brief, limit, used } = JSON.parse(String(direction)).view;
    const current = apply(undefined, { kind: "brief", brief, limit });
    if (current) {
      current.view.used = used;
      save("direction", current);
      db.prepare("UPDATE main.events SET links=? WHERE cursor=?").run(
        JSON.stringify({ direction: current.view }),
        cursor,
      );
    }
  }
  const pins: ReturnType<typeof pin>[] = JSON.parse(String(get("roles") ?? "[]"));
  for (const p of pins)
    save(JSON.stringify(["behavior", child.project, child.timeline, p.role]), {
      ...p,
      session: pin(p.role, child).session,
    });
  db.prepare(
    "INSERT INTO forkState SELECT branch,?,key,value FROM branchData WHERE branch=? AND key IN ('direction','memory','script')",
  ).run(cursor, child.timeline);
  db.prepare("INSERT INTO forkState VALUES(?,?,'roles',?)").run(
    child.timeline,
    cursor,
    JSON.stringify(pins),
  );
}

// Withdrawal is project-wide and permanent; descendant cutoffs cannot restore it.
export function revoke(db: DatabaseSync, scope: Scope, source: string) {
  const target = lookup(db, source);
  if (!target?.parent || target.parent !== scope.timeline) return false;
  const ids = new Set([source]);
  for (let n = 0; n !== ids.size; ) {
    n = ids.size;
    for (const b of catalog(db)) if (b.parent && ids.has(b.parent)) ids.add(b.scope.timeline);
  }
  for (const id of ids) {
    db.prepare("UPDATE branches SET revoked=1 WHERE id=?").run(id);
    db.prepare("UPDATE main.events SET payload=NULL,links='{}' WHERE timeline=?").run(id);
    db.prepare("DELETE FROM branchData WHERE branch=?").run(id);
    db.prepare("DELETE FROM branchRedactions WHERE branch=?").run(id);
    db.prepare("DELETE FROM forkState WHERE branch=?").run(id);
  }
  // A revision can be merged again into an unrelated branch. Follow both parents
  // before writing any redactions, independent of branch creation order.
  const scripts = new Map<string, { branch: Branch; saved: { event: string; view: ScriptView } }>();
  const children = new Map<string, string[]>();
  const withdrawn = new Set<string>();
  const key = (branch: string, revision: number) => JSON.stringify([branch, revision]);
  function link(parent: string, child: string) {
    const list = children.get(parent) ?? [];
    list.push(child);
    children.set(parent, list);
  }
  for (const branch of catalog(db)) {
    const id = branch.scope.timeline;
    const raw = state(db, id, "script");
    if (!raw) continue;
    const saved: { event: string; view: ScriptView } = JSON.parse(raw);
    scripts.set(id, { branch, saved });
    for (const revision of saved.view.history) {
      const child = key(id, revision.id);
      if (revision.parent) link(key(id, revision.parent), child);
      if (revision.restored) link(key(id, revision.restored), child);
      if (revision.merge) {
        const source = revision.merge;
        if (ids.has(source.timeline)) withdrawn.add(child);
        else link(key(source.timeline, source.revision), child);
      }
    }
  }
  // Set iteration also visits newly added descendants, once each.
  for (const parent of withdrawn)
    for (const child of children.get(parent) ?? []) withdrawn.add(child);
  if (withdrawn.size) withdrawOutput(db, (id, revision) => withdrawn.has(key(id, revision)));
  for (const [id, { branch, saved }] of scripts) {
    const affected = saved.view.history.filter((revision) => withdrawn.has(key(id, revision.id)));
    if (!affected.length) continue;
    for (const revision of affected) revision.lines = { hook: "", body: "", ending: "" };
    saved.view.approved = [];
    saved.view.proposals = [];
    const value = JSON.stringify(saved);
    if (branch.parent)
      db.prepare("UPDATE branchData SET value=? WHERE branch=? AND key='script'").run(value, id);
    else db.prepare("UPDATE main.metadata SET value=? WHERE key='script'").run(value);
    db.prepare("DELETE FROM forkState WHERE branch=? AND key='script'").run(id);
  }
  return true;
}

/** Current withdrawal overrides any historical inherited revision. */
export function restrictInherited(db: DatabaseSync, b: Branch) {
  if (!b.parent) return;
  const parent = lookup(db, b.parent);
  if (!parent) throw Error("Ancestry unavailable");
  const inherited = JSON.parse(state(db, b.scope.timeline, "memory") ?? "null");
  if (!inherited) return;
  const invalid = new Set<string>();
  let ancestor: Branch | undefined = b;
  while (ancestor?.parent) {
    const current = JSON.parse(state(db, ancestor.parent, "memory") ?? '{"view":{"sources":[]}}');
    for (const source of inherited.view.sources)
      if (
        source.cursor <= (ancestor.cutoff ?? 0) &&
        !current.view.sources.some((s: { id: string }) => s.id === source.id)
      )
        invalid.add(source.id);
    ancestor = lookup(db, ancestor.parent);
  }
  for (let n = -1; n !== invalid.size; ) {
    n = invalid.size;
    for (const source of inherited.view.sources)
      if (source.links.some((id: string) => invalid.has(id))) invalid.add(source.id);
  }
  if (!invalid.size) return;
  db.exec("SAVEPOINT inherited_access");
  try {
    const event = randomUUID();
    const cursor = Number(
      db
        .prepare(
          "INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links) VALUES(?,?,?,?,?,'system','[]','memory',NULL,?,?)",
        )
        .run(
          event,
          b.scope.project,
          b.scope.timeline,
          b.scope.room,
          b.scope.thread,
          randomUUID(),
          JSON.stringify({ trigger: "source withdrawn" }),
        ).lastInsertRowid,
    );
    inherited.cursor = cursor;
    inherited.view.sources = inherited.view.sources.filter(
      (s: { id: string }) => !invalid.has(s.id),
    );
    db.prepare("UPDATE branchData SET value=? WHERE branch=? AND key='memory'").run(
      JSON.stringify(inherited),
      b.scope.timeline,
    );
    // Staged inputs may already embed an earlier answer in the queue.
    const cleared = clearDerived(db, [...invalid]);
    // Context derivatives on this branch lose authority immediately.
    db.prepare(
      "UPDATE main.events SET payload=NULL,links=json_remove(links,'$.generation') WHERE timeline=? AND type IN ('batch','running')",
    ).run(b.scope.timeline);
    db.prepare("DELETE FROM branchData WHERE branch=? AND key IN ('script','experiments')").run(
      b.scope.timeline,
    );
    db.prepare("DELETE FROM forkState WHERE branch=? AND key IN ('memory','script')").run(
      b.scope.timeline,
    );
    const scriptEvent = randomUUID();
    db.prepare(
      "INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links) VALUES(?,?,?,?,?,'system','[]','withdrawal',NULL,?,?)",
    ).run(
      scriptEvent,
      b.scope.project,
      b.scope.timeline,
      b.scope.room,
      b.scope.thread,
      randomUUID(),
      JSON.stringify({ trigger: "source withdrawn" }),
    );
    db.prepare("INSERT OR REPLACE INTO branchData VALUES(?,'script',?)").run(
      b.scope.timeline,
      JSON.stringify({ event: scriptEvent, view: { history: [], proposals: [], approved: [] } }),
    );
    const pending: Task[] = JSON.parse(state(db, b.scope.timeline, "tasks") ?? "[]");
    const stale = new Set<string>();
    const tasks = pending.filter((task) => {
      if (["running", "stopping", "uncertain"].includes(task.state)) {
        if (task.state !== "uncertain") task.state = "stopping";
        task.afterStop = "stale";
        stale.add(task.id);
        return true;
      }
      if (
        (cleared && (task.stage || task.invitation)) ||
        task.replyTo ||
        (task.dependency && stale.has(task.dependency))
      ) {
        stale.add(task.id);
        return false;
      }
      return true;
    });
    db.prepare("UPDATE branchData SET value=? WHERE branch=? AND key='tasks'").run(
      JSON.stringify(tasks),
      b.scope.timeline,
    );
    db.exec("RELEASE inherited_access");
  } catch (error) {
    db.exec("ROLLBACK TO inherited_access; RELEASE inherited_access");
    throw error;
  }
}
