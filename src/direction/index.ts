import { randomUUID } from "node:crypto";
import { isRole, type Role } from "../agents/index.ts";
import { retained, shorts, validatePlan } from "./plan.ts";
import { retainTeamWork, validateTeamPlan } from "./team-plan.ts";
import type { DirectionAction, DirectionView } from "./types.ts";

function text(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    !value.includes("\0") &&
    Buffer.byteLength(value) <= 1024 &&
    Buffer.from(value).toString() === value
  );
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}
function fields(value: Record<string, unknown>, ...names: string[]) {
  return (
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}
export function validAction(a: unknown): a is DirectionAction {
  if (!record(a)) return false;
  switch (a.kind) {
    case "brief": {
      const b = a.brief;
      return (
        fields(a, "kind", "brief", "limit") &&
        typeof a.limit === "number" &&
        Number.isInteger(a.limit) &&
        a.limit > 0 &&
        a.limit <= 32 &&
        record(b) &&
        fields(b, "format", "intent", "audience", "constraints") &&
        Object.values(b).every(text)
      );
    }
    case "subscribe":
      return fields(a, "kind", "role", "stage") && isRole(a.role) && text(a.stage);
    case "respond":
      return (
        fields(a, "kind", "role", "stage", "trigger", "text") &&
        isRole(a.role) &&
        text(a.stage) &&
        text(a.text) &&
        (a.trigger === "coaching" || a.trigger === "challenge" || a.trigger === "volunteer")
      );
    case "invite":
      return (
        fields(a, "kind", "role", "trigger", "text") &&
        isRole(a.role) &&
        text(a.text) &&
        typeof a.trigger === "string" &&
        ["subscription", "volunteer", "challenge", "coaching", "specialist"].includes(a.trigger)
      );
    case "mode":
      return (
        fields(a, "kind", "mode") &&
        (a.mode === "collaborative" || a.mode === "supervised" || a.mode === "autonomous")
      );
    case "resolve":
    case "issue":
      return fields(a, "kind", "text") && text(a.text);
    case "plan":
      return (
        fields(a, "kind", "plan", "reason") &&
        text(a.reason) &&
        a.plan !== undefined &&
        Buffer.byteLength(JSON.stringify(a.plan)) <= 12000
      );
    case "team":
    case "propose":
    case "template":
      return fields(a, "kind");
    case "reject":
    case "discuss":
    case "accept":
      return fields(a, "kind", "id") && text(a.id);
    default:
      return false;
  }
}
export type Studio = {
  view: DirectionView;
  failures: number;
  done: Record<string, string>;
  approved?: string;
  peerUsed?: boolean;
  team?: boolean;
  teamEvidence?: Record<string, { response: string; question: string }>;
  teamSessions?: Partial<Record<Role, { session: string; work: Record<string, string> }>>;
  peerEvidence?: { stage: string; response: string; question: string };

  issue?: string;
  repair?: string;
  volunteers?: DirectionView["offers"];
  subscriptions?: Extract<DirectionAction, { kind: "subscribe" }>[];
};
export function apply(current: Studio | undefined, action: DirectionAction): Studio | undefined {
  if (action.kind === "brief") {
    if (current && action.limit !== current.view.limit) return;
    const { brief, limit } = action;
    return {
      view: {
        canInvite: false,
        brief,
        limit,
        mode: current?.view.mode ?? "collaborative",
        revision: (current?.view.revision ?? 0) + 1,
        used: current?.view.used ?? 0,
        status: "Awaiting approval",
        plan: shorts(),
        pending: {
          gate: "brief",
          id: randomUUID(),
          label: "Confirm brief",
          preview: JSON.stringify({ brief, limit }),
        },
      },
      failures: 0,
      done: {},
    };
  }

  if (!current) return;
  const v = current.view;
  if (
    (action.kind === "propose" || action.kind === "team") &&
    v.pending?.gate === "brief" &&
    v.used < v.limit
  ) {
    if (v.pending.label === "Review team plan") return;
    if (action.kind === "team") {
      if (v.limit - v.used < 7) return;
      current.team = true;
    } else delete current.team;
    waitFor(
      current,
      "planner",
      "Approve planning",
      JSON.stringify({
        brief: v.brief,
        template: v.plan,
        maximumAttempts: Math.min(3, v.limit - v.used),
      }),
    );
    return current;
  }
  if (action.kind === "mode") {
    v.mode = action.mode;
    if (v.pending?.gate === "brief" || v.pending?.gate === "planner")
      waitFor(current, v.pending.gate, v.pending.label, v.pending.preview);
    else if (v.pending) {
      delete v.pending;
      v.status = "Active";
    }
    return current;
  }
  if (action.kind === "resolve") {
    delete v.pending;

    v.status = "Decided";
    return current;
  }
  if ((action.kind === "subscribe" || action.kind === "respond") && canInvite(current)) {
    const stage = v.plan.find((step) => step.id === action.stage);
    if (!stage) return;
    if (action.kind === "respond") {
      if (!current.done[stage.id] || !current.done.writer || !current.done.critic) return;
      if (action.trigger === "volunteer" && current.volunteers)
        current.volunteers = current.volunteers.filter(
          (o) => o.role !== action.role || o.stage !== stage.id || o.text !== action.text,
        );
      return current;
    }
    if (!stage.needs.length || current.done[stage.id]) return;
    current.subscriptions ??= [];
    if (!current.subscriptions.some((s) => s.role === action.role && s.stage === action.stage))
      current.subscriptions.push(action);
    return current;
  }
  if (action.kind === "invite" && canInvite(current)) return current;
  if (
    action.kind === "issue" &&
    current.approved &&
    v.pending?.gate === "objection" &&
    !current.done.revision &&
    !current.issue &&
    v.plan.some((s) => s.id === "followup")
  ) {
    current.issue = action.text;

    waitFor(
      current,
      v.pending.gate,
      v.pending.label,
      v.pending.preview + "\nIssue: " + action.text,
    );
    return current;
  }
  if (action.kind === "plan" || action.kind === "template") {
    if (action.kind === "plan" && current.failures >= 3) return;
    delete current.volunteers;
    delete v.offers;
    delete current.subscriptions;
    delete current.repair;
    if (action.kind === "template") delete current.team;
    const plan =
      action.kind === "template"
        ? shorts()
        : current.team
          ? validateTeamPlan(action.plan, v.limit - v.used, v.plan, current.done)
          : validatePlan(action.plan);
    delete v.pending;
    delete current.approved;

    if (typeof plan === "string") {
      current.failures++;
      v.status =
        plan +
        (current.failures === 3
          ? " · Repairs exhausted. Use manual assignment or template."
          : " · Repairs left " + (3 - current.failures));
    } else {
      const ids = Object.keys(current.done);
      if (current.team) {
        current.done = retainTeamWork(v.plan, plan, current.done);
        if (current.teamEvidence)
          current.teamEvidence = Object.fromEntries(
            Object.entries(current.teamEvidence).filter(([id]) => current.done[id]),
          );
        for (const session of Object.values(current.teamSessions ?? {}))
          if (session)
            session.work = Object.fromEntries(
              Object.entries(session.work).filter(([id]) => current.done[id]),
            );
      } else if (ids.length) {
        current.done = Object.fromEntries(
          retained(v.plan, plan, ids).map((id) => [id, current.done[id] as string]),
        );
      }
      current.failures = 0;
      v.plan = plan;
      v.revision++;
      waitFor(
        current,
        "brief",
        current.team ? "Review team plan" : "Confirm brief",
        JSON.stringify({ brief: v.brief, plan, limit: v.limit }),
      );
    }
    return current;
  }
  if ("id" in action && v.pending?.id === action.id) {
    if (action.kind === "discuss") {
      v.status = "Discussion requested";
      return current;
    }
    if (action.kind === "reject") {
      delete current.approved;
      delete v.pending;
      v.status = "Rejected. Refine the brief or assign manually.";
      return current;
    }
    current.approved = v.pending.gate;

    delete v.pending;
    v.status = current.approved === "final" ? "Decided" : "Active";
    return current;
  }
}
export function waitFor(state: Studio, gate: string, label: string, preview: string) {
  state.view.pending = { gate, id: randomUUID(), label, preview };
  state.view.status = "Awaiting approval";
}

export function canInvite(state: Studio) {
  const { view, approved } = state;
  return (
    !!approved &&
    approved !== "planner" &&
    view.used < view.limit &&
    (view.status === "Active" || !!view.pending)
  );
}
export function replacesWork(action: DirectionAction) {
  return ["brief", "plan", "template", "resolve", "reject"].includes(action.kind);
}
