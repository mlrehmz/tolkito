import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { address } from "../agents/address.ts";
import { type BehaviorPin, pin } from "../agents/index.ts";
import { teamBrief } from "../agents/team.ts";
import { compileContext } from "../context/compiler.ts";
import { scriptInput } from "../context/script.ts";
import { canInvite } from "../direction/index.ts";
import type { Candidate, Pair } from "../evolution/types.ts";
import { choose } from "../execution/priority.ts";
import { checkTransfer } from "../policy/context.ts";
import { requiresApproval } from "../policy/stages.ts";
import type { FeedEvent, Generation, Request, Result, Scope } from "../studio/contracts.ts";
import { direction } from "./direction.ts";
import { evaluate, blocked as versionBlocked } from "./evaluation.ts";
import { change, claimStudy, settle } from "./evolution.ts";
import { checkFiles, editMemory, memoryView, resetPlan } from "./memory.ts";
import { replySource, replyText } from "./reply.ts";
import { saveScript, scriptState } from "./scripts.ts";

export type Task = {
  id: string;
  stage?: string;
  invitation?: string;
  expires?: number;
  sources?: string[];
  state: string;
  message?: string;
  invited?: BehaviorPin["role"][];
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
  | { op: "checkpoint"; id: string; result: { pairs: Pair[]; attempts: number } }
  | { op: "settle"; id: string; result: { pairs: Pair[]; attempts: number; reason?: string } }
  | { op: "claim"; local?: boolean; model: string }
  | { op: "publish"; attempt: string; sequence: number; text: string }
  | { op: "finish"; attempt: string; tokens?: number; notDispatched?: true };
export type Outcome =
  | { kind: "checkpoint" }
  | { kind: "comparison"; study: Candidate }
  | Result
  | { kind: "idle" }
  | {
      kind: "claim";
      identity?: { role: string; version: number };
      expires?: number;
      cursor: number;
      attempt: string;
      task: string;
      brief: string;
      text: string;
    };
export type TurnCommand = Extract<
  Request,
  {
    op:
      | "evaluate"
      | "evolve"
      | "script"
      | "memory"
      | "direct"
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
/** Include work whose prerequisite can no longer complete. */
function includeDependents(tasks: Task[], affected: Set<string>) {
  for (let previous = -1; previous !== affected.size; ) {
    previous = affected.size;
    for (const task of tasks)
      if (task.dependency && affected.has(task.dependency)) affected.add(task.id);
  }
}
function completedEvidence(db: DatabaseSync, scope: Scope, selectedOutput: string): string[] {
  const target = db
    .prepare(
      `SELECT json_extract(links,'$.attempt') AS attempt,cursor FROM events
       WHERE id=? AND project=? AND timeline=? AND room=? AND thread=? AND type IN ('batch','completed')`,
    )
    .get(selectedOutput, scope.project, scope.timeline, scope.room, scope.thread);
  if (typeof target?.attempt !== "string" || typeof target.cursor !== "number") return [];
  const completion = db
    .prepare(
      `SELECT cursor FROM events WHERE type='completed' AND project=? AND timeline=? AND room=? AND thread=?
       AND json_extract(links,'$.attempt')=? AND cursor>=? ORDER BY cursor LIMIT 1`,
    )
    .get(scope.project, scope.timeline, scope.room, scope.thread, target.attempt, target.cursor);
  if (typeof completion?.cursor !== "number") return [];
  const running = db
    .prepare(
      `SELECT links FROM events WHERE type='running' AND project=? AND timeline=? AND room=? AND thread=?
       AND json_extract(links,'$.attempt')=? AND cursor<? ORDER BY cursor DESC LIMIT 1`,
    )
    .get(
      scope.project,
      scope.timeline,
      scope.room,
      scope.thread,
      target.attempt,
      completion.cursor,
    );
  if (typeof running?.links !== "string") return [];
  const links = JSON.parse(running.links);
  const generation = links && typeof links === "object" ? links.generation : undefined;
  const evidence = generation && typeof generation === "object" ? generation.evidence : undefined;
  const used = evidence && typeof evidence === "object" ? evidence.used : undefined;
  if (!Array.isArray(used)) return [];
  const ids = new Set<string>();
  for (const source of used) {
    if (source && typeof source === "object" && typeof source.id === "string") {
      ids.add(source.id);
      if (ids.size >= 128) break;
    }
  }
  return [...ids];
}
function selectedReferences(db: DatabaseSync, attempt: string): string[] {
  const running = db
    .prepare(`SELECT links FROM events WHERE type='running' AND json_extract(links,'$.attempt')=?`)
    .get(attempt);
  if (typeof running?.links !== "string") throw Error("Approval expired");
  const links = JSON.parse(running.links);
  const generation = links && typeof links === "object" ? links.generation : undefined;
  const evidence = generation && typeof generation === "object" ? generation.evidence : undefined;
  const used = evidence && typeof evidence === "object" ? evidence.used : undefined;
  if (used === undefined) return [];
  if (!Array.isArray(used)) throw Error("Approval expired");
  return [
    ...new Set(
      used.flatMap((source) =>
        source &&
        typeof source === "object" &&
        source.kind === "reference" &&
        typeof source.id === "string"
          ? [source.id]
          : [],
      ),
    ),
  ];
}
/** Recognize a small opt-in set of short follow-ups; keep general messages independent. */
function isAnaphoricInstruction(text: string): boolean {
  if (Buffer.byteLength(text, "utf8") > 256) return false;
  const normalized = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}\u0640]/gu, "")
    .replace(/[آأإ]/gu, "ا")
    .replace(/ى/gu, "ي")
    .replace(/^(?:@[\p{L}\p{N}_-]+\s*)+/u, "")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .trim();
  const words = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0 || words.length > 12) return false;
  return (
    /^(?:please\s+)?(?:make|rewrite|revise|shorten|expand|continue|polish|improve|change|adjust|rework|try)\s+(?:it|that|this|the last one)\b/u.test(
      normalized,
    ) ||
    /^(?:rends|reecris|revise|raccourcis|developpe|continue|ameliore|change|reprends|ajuste)\s+(?:le|la|l|ca|cela|ce|cette|celui ci|celle ci)\b/u.test(
      normalized,
    ) ||
    /^(?:اجعل|اعد صياغ|اختصر|وسع|واصل|تابع|عدل|غير)(?:ها|ه|هذا|ذلك)?(?:\s+(?:اكثر|اقل|اقصر|اطول|اوضح|اجمل).*)?$/u.test(
      normalized,
    )
  );
}
function automaticFollowUp(
  db: DatabaseSync,
  scope: Scope,
  role: BehaviorPin["role"],
  beforeCursor: number,
  text: string,
) {
  if (!isAnaphoricInstruction(text)) return null;
  const previous = db
    .prepare(
      `SELECT id FROM events WHERE type='completed' AND actor=? AND project=? AND timeline=? AND room=? AND thread=?
       AND cursor<? ORDER BY cursor DESC LIMIT 1`,
    )
    .get(role, scope.project, scope.timeline, scope.room, scope.thread, beforeCursor);
  if (typeof previous?.id !== "string") return null;
  const quote = replySource(db, scope, previous.id, false);
  if (!quote?.ids.length || !quote.text) return null;
  return { quote, anchors: completedEvidence(db, scope, previous.id) };
}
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
        "INSERT INTO main.events(id,project,timeline,room,thread,actor,recipients,type,payload,command,links) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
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
    const script = scriptState(db);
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
          ...(script && row.id === script.event ? { script: script.view } : {}),
          ...(row.type === "memory" && Number(row.cursor) === memoryView(db).cursor
            ? { memory: memoryView(db).view }
            : {}),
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
  const studio = direction(db, scope, append, selected, save);
  function command(req: TurnCommand): Result {
    const tasks = load();
    if (req.op === "evaluate") {
      const event = randomUUID();
      const action = req.action;
      if (!evaluate(db, scope, action, event)) return { kind: "error", code: "conflict" };
      if (
        action.kind === "activate" ||
        action.kind === "restore" ||
        action.kind === "quarantine" ||
        action.kind === "dispute"
      ) {
        const withdrawal = action.kind === "quarantine" || action.kind === "dispute";
        const affected = new Set(
          tasks
            .filter(
              (task) =>
                task.identity?.role === action.role &&
                (!withdrawal || task.identity.version === action.version),
            )
            .map((task) => task.id),
        );
        const replan = tasks.some((task) => task.stage && affected.has(task.id));
        for (const task of tasks) if (replan && task.stage) affected.add(task.id);
        includeDependents(tasks, affected);
        for (const task of tasks) {
          if (!affected.has(task.id)) continue;
          if (["running", "stopping", "uncertain"].includes(task.state)) {
            task.afterStop = "stale";
            if (task.state === "running") {
              task.state = "stopping";
              append("stopping", { task: task.id, trigger: "Behavior selection changed" });
            }
          } else {
            task.state = "stale";
            append("stale", { task: task.id, trigger: "Behavior selection changed" });
          }
        }
        save(tasks);
        if (replan) {
          resetPlan(db);
          const plan = studio.load();
          if (plan) append("direction", { direction: plan.view });
        }
      }
      return append("evolution", { sender: "creator" }, req.id, event);
    }
    if (req.op === "evolve") {
      const event = randomUUID();
      if (!change(db, scope, req.action, event)) return { kind: "error", code: "conflict" };
      return append("evolution", { sender: "creator" }, req.id, event);
    }
    if (req.op === "script") {
      const event = randomUUID();
      if (!saveScript(db, scope, req.action, event)) return { kind: "error", code: "conflict" };
      return append("script", { sender: "creator", trigger: req.action.kind }, req.id, event);
    }
    if (req.op === "memory") {
      const receipt = append("memory", {}, req.id);
      const edit = editMemory(db, req.action, JSON.stringify(scope), receipt.cursor);
      if (!edit) return { kind: "error", code: "denied" };
      const interrupted = tasks.some((task) => task.stage && task.attempt);
      if (interrupted && !edit.cleared) resetPlan(db);
      for (const task of tasks) {
        if (["running", "stopping", "uncertain"].includes(task.state)) {
          task.afterStop = "stale";
          if (task.state !== "uncertain") {
            task.state = "stopping";
            append("stopping", { task: task.id, trigger: "context changed" });
          }
          continue;
        }
        if (
          ((edit.cleared || interrupted) && (task.stage || task.invitation || task.replyTo)) ||
          (task.dependency &&
            tasks.some(
              (parent) => parent.id === task.dependency && parent.afterStop === "stale",
            )) ||
          task.attempt
        ) {
          task.state = "stale";
          append("stale", { task: task.id, trigger: "context changed" });
        } else if (task.state === "blocked") task.state = "queued";
      }
      save(tasks);
      const updated = studio.load();
      if (updated) append("direction", { direction: updated.view });
      return {
        ...receipt,
        cursor: Number(db.prepare("SELECT max(cursor) AS n FROM events").get()?.n),
      };
    }
    if (req.op === "direct") return studio.command(tasks, req);
    if (req.op === "pauseRoom" || req.op === "resumeRoom") {
      const pause = req.op === "pauseRoom";
      if (paused() === pause) return { kind: "error", code: "conflict" };
      db.prepare("INSERT OR REPLACE INTO metadata VALUES('paused',?)").run(pause ? "yes" : "no");
      return append(pause ? "roomPaused" : "roomResumed", {}, req.id);
    }
    if (req.op === "send") {
      const budget = studio.load()?.view;
      if (budget && budget.used >= budget.limit) return { kind: "error", code: "unavailable" };
      if (req.dependsOn && !tasks.some((t) => t.id === req.dependsOn && !t.stage && !t.invitation))
        return { kind: "error", code: "denied" };
      const reply = req.replyTo ? replySource(db, scope, req.replyTo, !!req.independent) : null;
      if (req.replyTo && !reply) return { kind: "error", code: "denied" };
      if (Buffer.byteLength(replyText(req.text, reply?.text, reply?.author)) > 32000)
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
          invited: recipients,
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
            independent: req.independent ?? false,
            ...(req.revisionOf ? { revisionOf: req.revisionOf } : {}),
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
    if (target.stage && req.op === "steer") return conflict;
    let state: string;
    if (req.op === "resume" || req.op === "confirm") {
      if (
        req.op === "confirm"
          ? target.state !== "uncertain"
          : !["interrupted", "paused", "held"].includes(target.state)
      )
        return conflict;
      if (target.stage && target.attempt && req.op === "resume") return conflict;
      state =
        req.op === "confirm" && (target.stage || target.expires)
          ? "stale"
          : req.op === "confirm" && target.afterStop
            ? target.afterStop
            : "queued";
      if (target.stage && req.op === "resume") {
        const session = studio.load();
        if (!session) return conflict;
        if (
          requiresApproval(session.view.mode, target.stage) &&
          session.approved !== target.stage
        ) {
          target.state = "stale";
          append("stale", { task: target.id });
          return studio.advance(tasks, session, req.id, "resume");
        }
      }
      if (state !== "stale") delete target.afterStop;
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
    if (target.stage && (state === "cancelled" || state === "stopping" || state === "stale")) {
      const session = studio.load();
      if (session && session.view.status === "Active" && target.afterStop !== "stale") {
        session.view.status = "Stage stopped. Replan or resolve manually.";
        session.view.canInvite = canInvite(session);
        studio.save(session);
        append("direction", { direction: session.view });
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
        ...(req.op === "steer"
          ? { text: req.text, behaviorVersion: target.identity?.version ?? 1 }
          : {}),
      },
      req.id,
      event,
    );
  }

  function internal(req: Internal): Outcome {
    const tasks = load();
    const idle = { kind: "idle" as const };
    if (req.op === "checkpoint")
      return settle(db, req.id, req.result, true) ? { kind: "checkpoint" } : idle;
    if (req.op === "settle") return settle(db, req.id, req.result) ? append("evolution", {}) : idle;
    if (req.op === "claim") {
      if (paused() || tasks.some((t) => ["running", "stopping", "uncertain"].includes(t.state)))
        return idle;
      const study = claimStudy(db);
      if (study) return { kind: "comparison", study };
      let state = studio.load();
      const streak = Number(
        db.prepare("SELECT value FROM metadata WHERE key='humanStreak'").get()?.value ?? 0,
      );
      const unavailable = new Set(
        tasks
          .filter(
            (task) => task.state === "queued" && task.identity && versionBlocked(db, task.identity),
          )
          .map((task) => task.id),
      );
      if (unavailable.size) {
        if (tasks.some((task) => task.stage && unavailable.has(task.id))) {
          for (const task of tasks)
            if (task.stage && task.state === "queued") unavailable.add(task.id);
          resetPlan(db);
          state = studio.load();
          if (state) append("direction", { direction: state.view });
        }
        includeDependents(tasks, unavailable);
        for (const task of tasks)
          if (unavailable.has(task.id)) {
            task.state = "stale";
            append("stale", { task: task.id, trigger: "Behavior unavailable" });
          }
        save(tasks);
      }
      for (const task of tasks) {
        if (task.state !== "queued" || !state) continue;
        if (
          state.view.used >= state.view.limit ||
          (task.expires && (task.attempt || Date.now() >= task.expires))
        ) {
          task.state = "stale";
          append("stale", { task: task.id, trigger: task.expires ? "expired" : "budget" });
          save(tasks);
          if (state && task.stage) {
            state.view.status = "Budget exhausted. Resolve manually.";
            studio.save(state);
            append("direction", { direction: state.view });
          }
        }
      }
      const t = choose(
        tasks.filter((t) => t.state === "queued" && !t.dependency),
        streak,
      );
      if (!t) return idle;
      const input = t.correction ?? t.message ?? t.id;
      const source = db.prepare("SELECT payload,cursor FROM events WHERE id=?").get(input);
      if (typeof source?.payload !== "string") throw new Error("Missing input");
      const explicitReply =
        t.replyTo && !t.correction ? replySource(db, scope, t.replyTo, !!t.independent) : null;
      if (t.replyTo && !t.correction && !explicitReply) throw new Error("Unavailable reply");
      const identity = t.identity ?? selected("Writer");
      const { role } = identity;
      const memory = memoryView(db);
      const continuation =
        !t.replyTo &&
        !t.independent &&
        !t.stage &&
        !t.invitation &&
        !t.correction &&
        memory.view.followUp
          ? automaticFollowUp(db, scope, role, Number(source.cursor), source.payload)
          : null;
      const quote = explicitReply ?? continuation?.quote ?? null;
      let text = replyText(source.payload, quote?.text, quote?.author);
      const attempt = randomUUID();
      const brief = teamBrief(identity, t.invited ?? [role], !!t.independent);
      const draft =
        !t.stage && !t.invitation && (role === "Writer" || role === "Editor")
          ? scriptState(db)?.view.history.at(-1)
          : undefined;
      if (draft) text = scriptInput(text, draft);
      let evidence: Generation["evidence"];
      if (memory.view.sources.length || draft) {
        try {
          checkTransfer(
            memory.view.sources,
            !!req.local,
            !!(draft || quote?.text || t.stage || t.invitation),
          );
          const compiled = compileContext({
            sources: memory.view.sources,
            scope: JSON.stringify(scope),
            cutoff: memory.cursor,
            query: source.payload,
            ...(continuation ? { anchors: continuation.anchors } : {}),
            mandatory: text,
            budget: 32768 - Buffer.byteLength(brief),
            hosted: !req.local,
            explore: memory.view.explore,
          });
          checkFiles(
            db,
            memory,
            compiled.used.filter((item) => item.kind === "reference").map((item) => item.id),
          );
          text = compiled.text;
          if (Buffer.byteLength(text) + Buffer.byteLength(brief) > 32768) throw Error("narrow");
          const { used, omitted, tokens, reasons } = compiled;
          if (memory.view.sources.length)
            evidence = { used, omitted, tokens, ...(reasons ? { reasons } : {}) };
        } catch (error) {
          t.state = "blocked";
          save(tasks);
          append("blocked", {
            task: t.id,
            trigger:
              error instanceof Error && /clarif/i.test(error.message)
                ? "clarification"
                : "narrow or review local access",
          });
          return idle;
        }
      }
      if (state)
        db.prepare("INSERT OR REPLACE INTO metadata VALUES('humanStreak',?)").run(
          String(t.stage || t.invitation ? 0 : Math.min(2, streak + 1)),
        );
      if (state) {
        if (state.view.used >= state.view.limit) return idle;
        state.view.used++;
        state.view.canInvite = canInvite(state);
        studio.save(state);
        append("direction", { direction: state.view, trigger: "reserved" });
      }
      t.attempt = attempt;
      t.state = "running";
      t.sequence = 0;
      const target = Number(source?.cursor);
      const { cursor } = append("running", {
        task: t.id,
        attempt,
        role,
        generation: {
          ...(draft ? { scriptBase: draft.id } : {}),
          ...(evidence ? { evidence } : {}),
          model: req.model,
          brief,
          input,
          owner: role,
          pin: identity,
          trigger: t.correction ? "redirect" : (t.trigger ?? "default"),
          independent: t.independent ?? false,
          sources: [...(quote?.ids ?? t.sources ?? []), input],
          rationale: t.correction
            ? "Creator redirected this turn."
            : `Selected ${role} by ${t.trigger ?? "default"}.`,
          behavior: identity.version,
          skills: 1,
          maxTokens: 512,
          scope,
          target,
        },
      });
      save(tasks);
      return {
        kind: "claim",
        identity: { role, version: identity.version },
        ...(t.expires ? { expires: t.expires } : {}),
        cursor,
        attempt,
        task: t.id,
        brief,
        text,
      };
    }
    const t = tasks.find((t) => t.attempt === req.attempt);
    if (!t || !["running", "stopping"].includes(t.state)) return idle;
    const ref = { role: t.identity?.role ?? "Writer", task: t.id, attempt: req.attempt };
    if (t.state === "running") {
      try {
        checkFiles(db, memoryView(db), selectedReferences(db, req.attempt));
      } catch {
        t.state = "stopping";
        t.afterStop = "stale";
        save(tasks);
        db.prepare(
          "UPDATE main.events SET payload=NULL WHERE type='batch' AND json_extract(links,'$.attempt')=?",
        ).run(req.attempt);
        append("stale", { ...ref, trigger: "reference approval expired" });
        if (t.stage) {
          resetPlan(db);
          const session = studio.load();
          if (session) append("direction", { direction: session.view });
        }
      }
    }
    if (req.op === "publish") {
      if (
        (t.expires && Date.now() >= t.expires) ||
        t.state !== "running" ||
        req.sequence !== t.sequence + 1
      )
        return idle;
      t.sequence = req.sequence;
      save(tasks);
      return append("batch", { ...ref, text: req.text, sequence: req.sequence });
    }
    t.state =
      req.tokens === undefined
        ? "uncertain"
        : (t.afterStop ??
          (req.notDispatched
            ? "cancelled"
            : t.expires && Date.now() >= t.expires
              ? "stale"
              : "completed"));
    if (t.state === "completed")
      for (const dependent of tasks) if (dependent.dependency === t.id) delete dependent.dependency;
    save(tasks);
    const receipt = append(t.state, {
      ...ref,
      ...(req.tokens === undefined ? {} : { tokens: req.tokens }),
    });
    if (t.stage && t.state === "uncertain" && !t.afterStop) {
      const session = studio.load();
      if (session) {
        session.view.status =
          "Outcome uncertain. Confirm termination and replan or resolve manually.";
        session.view.canInvite = canInvite(session);
        studio.save(session);
        append("direction", { direction: session.view });
      }
    }
    if (t.stage && t.state === "completed")
      return studio.complete(tasks, t.stage, receipt.event, ref);
    return receipt;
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
