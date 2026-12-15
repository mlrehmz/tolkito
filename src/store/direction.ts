import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BehaviorPin } from "../agents/index.ts";
import { assess, proposal } from "../direction/contributions.ts";
import type { Studio } from "../direction/index.ts";
import { apply, canInvite, replacesWork, waitFor } from "../direction/index.ts";
import type { PeerAction } from "../inference/index.ts";
import { requiresApproval } from "../policy/stages.ts";
import type { FeedEvent, Result, Scope } from "../studio/contracts.ts";
import { replySource } from "./reply.ts";
import { consultation, stageContext } from "./stage-context.ts";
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
  function queueStage(
    tasks: Task[],
    role: BehaviorPin["role"],
    text: string,
    assignment: Pick<
      Task,
      | "stage"
      | "sources"
      | "trigger"
      | "independent"
      | "peerRequest"
      | "peerReturn"
      | "consult"
      | "plannerOutput"
    >,
    peerFrom?: BehaviorPin["role"],
  ) {
    if (tasks.length >= 128 || Buffer.byteLength(text) > 31000) return false;
    const id = "studio-" + randomUUID();
    tasks.push({ id, identity: selected(role), state: "queued", sequence: 0, ...assignment });
    append(
      "queued",
      {
        task: id,
        role,
        recipients: [role],
        sender: "system",
        text,
        ...(peerFrom ? { peerFrom } : {}),
        ...(assignment.trigger ? { trigger: assignment.trigger } : {}),
      },
      undefined,
      id,
    );
    return true;
  }
  function canConsult(state: Studio, unreservedCalls = 1) {
    const remaining = state.view.plan.filter(
      (step) => !state.done[step.id] && (step.id !== "followup" || state.issue),
    ).length;
    return (
      state.view.status === "Active" &&
      !state.peerUsed &&
      state.view.limit - state.view.used >= remaining + unreservedCalls
    );
  }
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
              deliverable: state.team
                ? 'Design a task graph for this brief as a JSON array only. Use 4–7 compact objects with id, owner, needs, deliverable, criteria, tools:[], limit:1. Use Interviewer and Editor only if their contributions help this brief. Start Writer and Critic independently with needs:[], and finish with a Director synthesis that indirectly depends on every assignment. Use distinct lowercase IDs, with prerequisites appearing first. Add consult:["Editor","Interviewer"] or choose other permitted roles for at least one dependent assignment before the final synthesis. The agent is free to choose one of the listed peers. The consultation costs two additional generations. No invented execution or file activity. Use very short deliverable and criteria values.'
                : "Propose a Shorts plan. Return only a JSON array matching the template. Keep all IDs, owners, dependencies, limits and empty tools. Adapt deliverables and criteria to the brief.",
              criteria: [
                state.repair ?? "",
                state.team
                  ? "Available dispatches after this plan: " + (v.limit - v.used - 1)
                  : JSON.stringify(v.plan),
              ].join("\n"),
            }
          : v.plan.find((s) => !state.done[s.id] && (s.id !== "followup" || state.issue));
      const independent = step?.needs.length === 0;
      const quote = (id: string) => replySource(db, scope, id, false);
      const routed = step ? stageContext(state, step, quote) : null;
      if (!step) {
        const context = Object.entries(state.done)
          .map(([name, id]) => `${name}: ${quote(id)?.text ?? ""}`)
          .join("\n");
        if (requiresApproval(v.mode, "final")) waitFor(state, "final", "Approve decision", context);
        else v.status = "Decided";
      } else if (!routed) {
        v.status =
          "A prerequisite contribution is unavailable. Review the plan or resolve manually.";
      } else if (v.used >= v.limit) {
        v.status = "Budget exhausted. Resolve manually.";
      } else if (requiresApproval(v.mode, step.id) && state.approved !== step.id) {
        waitFor(
          state,
          step.id,
          step.id === "objection" ? "Choose direction" : "Approve " + step.id,
          [step.deliverable, step.criteria, routed.text, state.issue ?? ""].join("\n"),
        );
      } else {
        const issue =
          state.issue && step.id === "followup" ? "\nUnresolved issue: " + state.issue : "";
        const planner = step.id === "planner";
        const text = planner
          ? [JSON.stringify(v.brief), step.deliverable, step.criteria].join("\n")
          : [
              `Recipient: ${step.owner} · Stage: ${step.id}`,
              "Approved creator brief:\n" + JSON.stringify(v.brief),
              `Deliverable: ${step.deliverable}\nAcceptance criteria: ${step.criteria}`,
              independent
                ? "Independent stage. Form your own contribution from the brief."
                : "Work from the direct prerequisites. Use supporting background for continuity. Treat peer contributions as attributed work to assess. Explain what you adopt or disagree with. Credit advice only when the named role’s answer appears below. Never invent a consultation.",
              state.team
                ? "consult" in step && step.consult
                  ? "Use consult_peer to choose a permitted teammate and ask a specific question about the work. Ask for useful advice before completing this contribution."
                  : ""
                : !independent && canConsult(state, 2)
                  ? "If a teammate can resolve a specific gap, write your provisional contribution and end with one line: Consult <Role>: <question>. The workspace will send the question and return the response before this stage finishes."
                  : "Complete the stage with the available evidence. Do not request a consultation.",
              "If a separate investigation would help, optionally end with Volunteer: followed by a short purpose.",
              routed.text + issue,
            ]
              .filter(Boolean)
              .join("\n\n");
        if (
          !queueStage(tasks, step.owner, text, {
            stage: step.id,
            sources: routed.sources,
            trigger: step.id,
            independent,
            ...("consult" in step && step.consult
              ? { consult: Array.isArray(step.consult) ? step.consult : [step.consult] }
              : {}),
            ...(planner && state.team ? { plannerOutput: 1024 as const } : {}),
          })
        )
          v.status = "Capacity reached. Assign manually.";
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
      if (state.peerEvidence && !state.done[state.peerEvidence.stage]) delete state.peerEvidence;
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
    task: Task,
    event: string,
    ref: { role: BehaviorPin["role"]; task: string; attempt: string },
    peerAction?: PeerAction,
  ) {
    const state = studio.load();
    if (!state) throw Error("Missing direction");
    const stage = task.stage;
    if (!stage) throw Error("Missing stage");
    const answer = replySource(db, scope, event, false)?.text.trim();
    if (stage === "planner") {
      proposal(state, answer ?? "");
      return advance(tasks, state, undefined, "Director proposal");
    }
    const step = state.view.plan.find((item) => item.id === stage);
    const routed = step && stageContext(state, step, (id) => replySource(db, scope, id, false));
    if (task.peerRequest && step) {
      const { original, draft, question } = task.peerRequest;
      const result =
        answer &&
        routed &&
        queueStage(
          tasks,
          step.owner,
          [
            `Recipient: ${step.owner} · Continue stage: ${stage}`,
            "Approved creator brief:\n" + JSON.stringify(state.view.brief),
            `Deliverable: ${step.deliverable}\nAcceptance criteria: ${step.criteria}`,
            "Review the answer to your consultation, explain how it affects your draft, and return the completed deliverable. Do not request another consultation even if the stage criteria mention one.",
            `Your provisional contribution:\n${draft}`,
            `Question: ${question}\nReply from ${ref.role}:\n${answer}`,
            routed.text,
          ].join("\n\n"),
          {
            stage,
            sources: [...routed.sources, original, event],
            trigger: "peer reply",
            peerReturn: true,
          },
          ref.role,
        );
      if (result) {
        if (state.team) {
          state.teamEvidence ??= {};
          state.teamEvidence[stage] = { response: event, question };
        } else state.peerEvidence = { stage, response: event, question };
      } else state.view.status = "Peer reply is missing or exceeds capacity. Review the plan.";
      return advance(
        tasks,
        state,
        undefined,
        result ? "Peer reply routed" : "Peer reply unavailable",
      );
    }
    const typedCall =
      state.team &&
      task.consult &&
      peerAction &&
      task.consult.includes(peerAction.role) &&
      peerAction.question.trim() &&
      Buffer.byteLength(peerAction.question) <= 512 &&
      !peerAction.question.includes("\0")
        ? { ...peerAction, draft: answer ?? "" }
        : undefined;
    if (state.team && ((task.consult && !typedCall) || (peerAction && !typedCall))) {
      state.view.status = "The planned consultation was not produced. Review or replan.";
      return advance(tasks, state, undefined, "Consultation unavailable");
    }
    const call = state.team
      ? typedCall
      : answer && step?.needs.length && !task.peerReturn && consultation(answer, ref.role);
    if (
      call &&
      routed &&
      (state.team
        ? state.view.status === "Active" && state.view.used + 2 <= state.view.limit
        : canConsult(state)) &&
      queueStage(
        tasks,
        call.role,
        [
          `Recipient: ${call.role} · Consultation from ${ref.role} · Stage: ${stage}`,
          "Approved creator brief:\n" + JSON.stringify(state.view.brief),
          `Question from ${ref.role}: ${call.question}`,
          `${ref.role}'s provisional contribution:\n${call.draft}`,
          "Answer the question directly in one or two short sentences. Use only the brief and draft. Do not rewrite the script or request another consultation.",
          routed.text,
        ].join("\n\n"),
        {
          stage,
          sources: [...routed.sources, event],
          trigger: "peer consultation",
          peerRequest: { original: event, draft: call.draft, question: call.question },
        },
        ref.role,
      )
    ) {
      if (!state.team) state.peerUsed = true;
      return advance(tasks, state, undefined, "Peer consultation routed");
    }
    if (typedCall) {
      state.view.status = "The planned consultation could not be queued. Review or replan.";
      return advance(tasks, state, undefined, "Consultation unavailable");
    }
    const previous = Object.values(state.done).flatMap((id) => {
      const peer = replySource(db, scope, id, false);
      return peer?.author === ref.role ? [peer.text] : [];
    });
    if (assess(state, stage, event, answer, previous))
      append("similarity", { ...ref, trigger: "Similar wording" });
    if (state.team && task.identity && state.done[stage] === event) {
      state.teamSessions ??= {};
      const session = state.teamSessions[ref.role] ?? { session: task.identity.session, work: {} };
      session.work[stage] = event;
      state.teamSessions[ref.role] = session;
    }
    return advance(tasks, state);
  }
  return { ...studio, advance, command, complete };
}
