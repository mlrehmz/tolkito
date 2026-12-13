import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { address } from "../agents/address.ts";
import { type BehaviorPin, pin } from "../agents/index.ts";
import type { FeedEvent, Request, Result, Scope } from "../studio/contracts.ts";
import { replySource, replyText } from "./reply.ts";

type Task = {
  id: string;
  state: string;
  message?: string;
  replyTo?: string;
  identity?: BehaviorPin;
  trigger?: string;
  independent?: boolean;
  dependency?: string;
  correction?: string;
  attempt?: string;
  sequence: number;
  afterStop?: string;
};
export type Internal =
  | { op: "claim"; model: string }
  | { op: "publish"; attempt: string; sequence: number; text: string }
  | { op: "finish"; attempt: string; tokens?: number };
export type Outcome =
  | Result
  | { kind: "idle" }
  | { kind: "claim"; cursor: number; attempt: string; task: string; brief: string; text: string };
export type TurnCommand = Extract<
  Request,
  {
    op:
      | "pauseRoom"
      | "resumeRoom"
      | "send"
      | "steer"
      | "stop"
      | "cancel"
      | "pause"
      | "resume"
      | "confirm";
  }
>;
export function turns(db: DatabaseSync, scope: Scope) {
  const load = (): Task[] =>
    JSON.parse(
      String(db.prepare("SELECT value FROM metadata WHERE key='tasks'").get()?.value ?? "[]"),
    );
  function save(tasks: Task[]) {
    db.prepare("INSERT OR REPLACE INTO metadata VALUES('tasks',?)").run(
      JSON.stringify(tasks.filter((t) => !["completed", "cancelled", "stale"].includes(t.state))),
    );
  }
  function append(
    type: string,
    data: Omit<FeedEvent, "cursor" | "event" | "type">,
    command: string = randomUUID(),
    event: string = randomUUID(),
  ) {
    const { text, ...links } = data;
    const sender =
      data.sender ??
      (type === "queued" || (text !== undefined && type !== "batch")
        ? "creator"
        : (data.role ?? "system"));
    const result = db
      .prepare(
        "INSERT INTO events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        event,
        scope.project,
        scope.timeline,
        scope.room,
        scope.thread,
        sender,
        JSON.stringify(data.recipients ?? []),
        type,
        text ?? null,
        command,
        JSON.stringify({ ...links, at: Date.now() }),
      );
    return { kind: "receipt" as const, event, cursor: Number(result.lastInsertRowid) };
  }
  function feed(after: number, cursor: number): Result {
    if (after > cursor) return { kind: "error", code: "conflict" };
    const events = db
      .prepare(
        "SELECT cursor,id,type,payload,links,actor,thread FROM events WHERE cursor>? ORDER BY cursor LIMIT 64",
      )
      .all(after)
      .map((row) => {
        const links = JSON.parse(String(row.links));
        const data = Array.isArray(links) ? (links.length ? { task: links[0].event } : {}) : links;
        return {
          cursor: Number(row.cursor),
          event: String(row.id),
          type: row.type === "message" && row.payload === null ? "redacted" : String(row.type),
          sender: String(row.actor),
          thread: String(row.thread),
          ...data,
          ...(row.payload === null ? {} : { text: String(row.payload) }),
        };
      });
    return { kind: "feed", events, cursor };
  }
  // One committed selection per role and timeline, independent of future catalog defaults.
  function selected(role: BehaviorPin["role"]) {
    const key = JSON.stringify(["behavior", scope.project, scope.timeline, role]);
    const saved = db.prepare("SELECT value FROM metadata WHERE key=?").get(key);
    if (saved) return JSON.parse(String(saved.value)) as BehaviorPin;
    const snapshot = pin(role, scope);
    db.prepare("INSERT INTO metadata VALUES(?,?)").run(key, JSON.stringify(snapshot));
    return snapshot;
  }
  function paused() {
    return db.prepare("SELECT value FROM metadata WHERE key='paused'").get()?.value === "yes";
  }
  function command(req: TurnCommand): Result {
    const tasks = load();
    if (req.op === "pauseRoom" || req.op === "resumeRoom") {
      const pause = req.op === "pauseRoom";
      if (paused() === pause) return { kind: "error", code: "conflict" };
      db.prepare("INSERT OR REPLACE INTO metadata VALUES('paused',?)").run(pause ? "yes" : "no");
      return append(pause ? "roomPaused" : "roomResumed", {}, req.id);
    }
    if (req.op === "send") {
      if (req.dependsOn && !tasks.some((t) => t.id === req.dependsOn))
        return { kind: "error", code: "denied" };
      const reply = req.replyTo ? replySource(db, scope, req.replyTo, !!req.independent) : null;
      if (req.replyTo && !reply) return { kind: "error", code: "denied" };
      if (Buffer.byteLength(replyText(req.text, reply?.text)) > 32000)
        return { kind: "error", code: "invalid" };
      const route = address(req.text, req.recipients, reply?.author);
      if (!route) return { kind: "error", code: "invalid" };
      const { recipients, trigger } = route;
      if (tasks.length + recipients.length > 128) return { kind: "error", code: "unavailable" };
      const message = randomUUID();
      let cursor = 0;
      for (const [index, role] of recipients.entries()) {
        const id = index === 0 ? message : randomUUID();
        const link = req.replyTo ? { replyTo: req.replyTo } : {};
        tasks.push({
          id,
          message,
          ...link,
          identity: selected(role),
          trigger,
          independent: req.independent ?? false,
          state: "queued",
          sequence: 0,
          ...(req.dependsOn ? { dependency: req.dependsOn } : {}),
        });
        cursor = append(
          "queued",
          {
            task: id,
            message,
            role,
            recipients,
            trigger,
            ...link,
            ...(index === 0 ? { text: req.text } : {}),
          },
          index === 0 ? req.id : randomUUID(),
          id,
        ).cursor;
      }
      save(tasks);
      return { kind: "receipt", event: message, cursor };
    }
    const target = tasks.find((t) => t.id === req.task);
    const conflict = { kind: "error", code: "conflict" } as const;
    if (!target) return { kind: "error", code: "denied" };
    let state: string;
    if (req.op === "resume" || req.op === "confirm") {
      if (
        req.op === "confirm"
          ? target.state !== "uncertain"
          : !["interrupted", "paused", "held"].includes(target.state)
      )
        return conflict;
      state = req.op === "confirm" && target.afterStop ? target.afterStop : "queued";
      delete target.afterStop;
    } else {
      if (!["queued", "running", "held", "interrupted", "paused"].includes(target.state))
        return conflict;
      state = req.op === "cancel" ? "cancelled" : req.op === "pause" ? "paused" : "interrupted";
      if (req.op === "cancel" || req.op === "steer") {
        const affected = new Set([target.id]);
        for (const t of tasks)
          if (t.dependency && affected.has(t.dependency) && t.state !== "cancelled") {
            affected.add(t.id);
            t.state = req.op === "cancel" ? "cancelled" : "stale";
            append(t.state, { role: t.identity?.role ?? "Writer", task: t.id });
          }
      }
      if (target.state === "running") {
        target.afterStop = state;
        state = "stopping";
      }
    }
    target.state = state;
    const event = randomUUID();
    if (req.op === "steer") target.correction = event;
    save(tasks);
    return append(
      state === "queued" ? "resumed" : state,
      {
        role: target.identity?.role ?? "Writer",
        sender: "creator",
        task: target.id,
        ...(target.attempt ? { attempt: target.attempt } : {}),
        ...(req.op === "steer" ? { text: req.text } : {}),
      },
      req.id,
      event,
    );
  }

  function internal(req: Internal): Outcome {
    const tasks = load();
    const idle = { kind: "idle" as const };
    if (req.op === "claim") {
      if (paused() || tasks.some((t) => ["running", "stopping", "uncertain"].includes(t.state)))
        return idle;
      const t = tasks.find((t) => t.state === "queued" && !t.dependency);
      if (!t) return idle;
      const input = t.correction ?? t.message ?? t.id;
      const source = db.prepare("SELECT payload,cursor FROM events WHERE id=?").get(input);
      if (typeof source?.payload !== "string") throw new Error("Missing input");
      const reply =
        t.replyTo && !t.correction ? replySource(db, scope, t.replyTo, !!t.independent) : null;
      if (t.replyTo && !t.correction && !reply) throw new Error("Unavailable reply");
      const text = replyText(source.payload, reply?.text);
      const attempt = randomUUID();
      const identity = t.identity ?? selected("Writer");
      const { role, brief } = identity;
      t.attempt = attempt;
      t.state = "running";
      t.sequence = 0;
      const target = Number(source?.cursor);
      const { cursor } = append("running", {
        task: t.id,
        attempt,
        role,
        generation: {
          model: req.model,
          brief,
          input,
          owner: role,
          pin: identity,
          trigger: t.correction ? "redirect" : (t.trigger ?? "default"),
          independent: t.independent ?? false,
          sources: [...(reply?.ids ?? []), input],
          rationale: t.correction
            ? "Creator redirected this turn."
            : `Selected ${role} by ${t.trigger ?? "default"}.`,
          behavior: 1,
          skills: 1,
          maxTokens: 512,
          scope,
          target,
        },
      });
      save(tasks);
      return { kind: "claim", cursor, attempt, task: t.id, brief, text };
    }
    const t = tasks.find((t) => t.attempt === req.attempt);
    if (!t || !["running", "stopping"].includes(t.state)) return idle;
    const ref = { role: t.identity?.role ?? "Writer", task: t.id, attempt: req.attempt };
    if (req.op === "publish") {
      if (t.state !== "running" || req.sequence !== t.sequence + 1) return idle;
      t.sequence = req.sequence;
      save(tasks);
      return append("batch", { ...ref, text: req.text, sequence: req.sequence });
    }
    t.state = req.tokens === undefined ? "uncertain" : (t.afterStop ?? "completed");
    if (t.state === "completed")
      for (const dependent of tasks) if (dependent.dependency === t.id) delete dependent.dependency;
    save(tasks);
    return append(t.state, { ...ref, ...(req.tokens === undefined ? {} : { tokens: req.tokens }) });
  }
  function recover() {
    const tasks = load();
    let changed = false;
    for (const t of tasks) {
      if (!["queued", "running", "stopping"].includes(t.state)) continue;
      t.state = t.state === "queued" ? "held" : "uncertain";
      append(t.state, {
        role: t.identity?.role ?? "Writer",
        task: t.id,
        ...(t.attempt ? { attempt: t.attempt } : {}),
      });
      changed = true;
    }
    if (changed) save(tasks);
  }
  return { command, feed, internal, recover };
}
