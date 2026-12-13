import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BehaviorPin } from "../agents/index.ts";
import { assess, proposal } from "../direction/contributions.ts";
import type { Studio } from "../direction/index.ts";
import { apply, canInvite, replacesWork, waitFor } from "../direction/index.ts";
import { requiresApproval } from "../policy/stages.ts";
import type { FeedEvent, Result, Scope } from "../studio/contracts.ts";
import { replySource } from "./reply.ts";
import type { Task, TurnCommand } from "./turns.ts";

type Append = (
  type: string,
  data: Omit<FeedEvent, "cursor" | "event" | "type">,
  command?: string,
  event?: string,
) => Extract<Result, { kind: "receipt" }>;
/** Called inside the room transaction. An accepted transition and its next invitation commit together. */
export function direction(
  db: DatabaseSync,
  scope: Scope,
  append: Append,
  selected: (role: BehaviorPin["role"]) => BehaviorPin,
  save: (tasks: Task[]) => void,
) {
  const studio = {
    load(): Studio | undefined {
      const row = db.prepare("SELECT value FROM metadata WHERE key='direction'").get();
      return row ? JSON.parse(String(row.value)) : undefined;
    },
    save(state: Studio) {
      db.prepare("INSERT OR REPLACE INTO metadata VALUES('direction',?)").run(
        JSON.stringify(state),
      );
    },
  };
  function invite(
    tasks: Task[],
    state: Studio,
    role: BehaviorPin["role"],
    trigger: string,
    purpose: string,
    stage?: string,
  ) {
    const invitation = JSON.stringify([role, stage, purpose.trim().toLowerCase()]);
    if (tasks.some((t) => t.invitation === invitation)) return true;
    if (tasks.length >= 128) return false;
    const source = stage ? state.done[stage] : undefined;
    const quote = source ? replySource(db, scope, source, false) : undefined;
    if (stage && !quote) return false;
    const text = [
      JSON.stringify(state.view.brief),
      trigger,
      purpose,
      quote ? quote.author + " · " + stage + " (reference only)\n" + quote.text : "",
    ].join("\n");
    if (Buffer.byteLength(text) > 31000) return false;
    const id = "studio-" + randomUUID();
    const lifetime = trigger === "specialist" ? { expires: Date.now() + 300000 } : {};
    tasks.push({
      id,
      identity: selected(role),
      invitation,
      trigger,
      sources: quote?.ids ?? [],
      ...lifetime,
      state: "queued",
      sequence: 0,
    });
    append(
      "queued",
      { task: id, role, recipients: [role], trigger, sender: "system", text },
      undefined,
      id,
    );
    return true;
  }
  function advance(tasks: Task[], state: Studio, command?: string, trigger = "progress") {
    const v = state.view;
    if (state.subscriptions && v.status === "Active") {
      state.subscriptions = state.subscriptions.filter(({ role, stage }) => {
        if (!state.done[stage]) return true;
        if (!invite(tasks, state, role, "subscription", "Review " + stage, stage))
          append("missed", { role, trigger: stage });
        return false;
      });
    }
    if (
      v.status === "Active" &&
      !tasks.some(
        (t) => t.stage && t.state !== "completed" && t.state !== "stale" && t.afterStop !== "stale",
      )
    ) {
      const step =
        state.approved === "planner"
          ? {
              id: "planner",
              owner: "Director" as const,
              needs: [],
              deliverable:
                "Propose a Shorts plan. Return only a JSON array matching the template. Keep all IDs, owners, dependencies, limits and empty tools. Adapt deliverables and criteria to the brief.",
              criteria: [state.repair ?? "", JSON.stringify(v.plan)].join("\n"),
            }
          : v.plan.find((s) => !state.done[s.id] && (s.id !== "followup" || state.issue));
      const independent = step?.needs.length === 0;
      const sources: string[] = [];
      const context = independent
        ? ""
        : Object.entries(state.done)
            .map(([stage, id]) => {
              sources.push(id);
              return stage + ": " + (replySource(db, scope, id, false)?.text ?? "");
            })
            .join("\n");
      if (!step) {
        if (requiresApproval(v.mode, "final")) waitFor(state, "final", "Approve decision", context);
        else v.status = "Decided";
      } else if (v.used >= v.limit) {
        v.status = "Budget exhausted. Resolve manually.";
      } else if (requiresApproval(v.mode, step.id) && state.approved !== step.id) {
        waitFor(
          state,
          step.id,
          step.id === "objection" ? "Choose direction" : "Approve " + step.id,
          [step.deliverable, step.criteria, context, state.issue ?? ""].join("\n"),
        );
      } else {
        const id = "studio-" + randomUUID();
        const issue =
          state.issue && step.id === "followup" ? "\nUnresolved issue: " + state.issue : "";
        const text = [
          JSON.stringify(v.brief),
          step.deliverable + " · " + step.criteria,
          step.id === "planner"
            ? ""
            : "If a separate investigation would help, optionally end with Volunteer: followed by a short purpose.",
          context + issue,
        ].join("\n");
        if (tasks.length >= 128 || Buffer.byteLength(text) > 31000)
          v.status = "Capacity reached. Assign manually.";
        else {
          tasks.push({
            id,
            stage: step.id,
            sources,
            trigger: step.id,
            identity: selected(step.owner),
            state: "queued",
            sequence: 0,
            independent,
          });
          append(
            "queued",
            {
              task: id,
              role: step.owner,
              recipients: [step.owner],
              sender: "system",
              trigger: step.id,
              text,
            },
            undefined,
            id,
          );
        }
      }
    }
    v.offers = state.done.writer && state.done.critic ? (state.volunteers ?? []) : [];
    v.canInvite = canInvite(state);
    save(tasks);
    studio.save(state);
    return append(
      "direction",
      { direction: v, sender: command ? "creator" : "system", trigger },
      command,
    );
  }

  function command(tasks: Task[], req: Extract<TurnCommand, { op: "direct" }>): Result {
    const state = apply(studio.load(), req.action);
    if (!state) return { kind: "error", code: "conflict" };
    if (req.action.kind === "invite" || req.action.kind === "respond") {
      const { role, trigger, text } = req.action;
      const stage = req.action.kind === "respond" ? req.action.stage : undefined;
      if (!invite(tasks, state, role, trigger, text, stage))
        return { kind: "error", code: "unavailable" };
    }
    if (req.action.kind === "subscribe")
      append("subscription", {
        role: req.action.role,
        trigger: req.action.stage,
        sender: "creator",
      });
    if (req.action.kind === "plan")
      append("proposal", { sender: "creator", text: JSON.stringify(req.action) });
    if (req.action.kind === "resolve" || req.action.kind === "issue")
      append(req.action.kind, { text: req.action.text, sender: "creator" });
    if (req.action.kind === "mode") {
      for (const t of tasks) {
        if (
          t.stage &&
          t.state === "queued" &&
          !t.attempt &&
          requiresApproval(state.view.mode, t.stage) &&
          state.approved !== t.stage
        ) {
          t.state = "stale";
          append("stale", { task: t.id });
        }
      }
    }
    if (replacesWork(req.action)) {
      for (const t of tasks.filter((t) => t.stage || t.invitation)) {
        if (t.state === "running") {
          t.state = "stopping";
          t.afterStop = "stale";
        } else if (t.state === "uncertain" || t.state === "stopping") t.afterStop = "stale";
        else t.state = "stale";
        append(t.state, { task: t.id });
      }
    }
    return advance(tasks, state, req.id, req.action.kind);
  }
  function complete(
    tasks: Task[],
    stage: string,
    event: string,
    ref: { role: BehaviorPin["role"]; task: string; attempt: string },
  ) {
    const state = studio.load();
    if (!state) throw Error("Missing direction");
    const answer = replySource(db, scope, event, false)?.text.trim();
    if (stage === "planner") {
      proposal(state, answer ?? "");
      return advance(tasks, state, undefined, "Director proposal");
    }
    const previous = Object.values(state.done).flatMap((id) => {
      const peer = replySource(db, scope, id, false);
      return peer?.author === ref.role ? [peer.text] : [];
    });
    if (assess(state, stage, event, answer, previous))
      append("similarity", { ...ref, trigger: "Similar wording" });
    return advance(tasks, state);
  }
  return { ...studio, advance, command, complete };
}
