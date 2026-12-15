import { isRole } from "../agents/index.ts";
import type { Step } from "./plan.ts";

/** Validate the Director's graph against existing role, authority and budget limits. */
export function validateTeamPlan(
  input: unknown,
  remaining: number,
  previous: Step[] = [],
  done: Record<string, string> = {},
): Step[] | string {
  if (!Array.isArray(input) || input.length < 4 || input.length > 10)
    return "Team plans require four to ten bounded assignments.";
  const graph: Step[] = [];
  const ids = new Set<string>();
  for (const item of input) {
    const step = item as Partial<Step> | null;
    const peers = Array.isArray(step?.consult) ? step.consult : step?.consult ? [step.consult] : [];
    if (
      !step ||
      typeof step !== "object" ||
      !Object.keys(step).every((key) =>
        ["id", "owner", "deliverable", "criteria", "needs", "tools", "limit", "consult"].includes(
          key,
        ),
      ) ||
      typeof step.id !== "string" ||
      !/^[a-z][a-z0-9-]{0,23}$/.test(step.id) ||
      ["brief", "planner", "final", "followup", "constructor", "prototype"].includes(step.id) ||
      ids.has(step.id) ||
      !isRole(step.owner) ||
      ![step.deliverable, step.criteria].every(
        (field) =>
          typeof field === "string" &&
          !!field.trim() &&
          Buffer.byteLength(field) <= 1024 &&
          Buffer.from(field).toString() === field &&
          !field.includes("\0"),
      ) ||
      !Array.isArray(step.needs) ||
      !step.needs.every((id) => typeof id === "string" && ids.has(id)) ||
      new Set(step.needs).size !== step.needs.length ||
      step.limit !== 1 ||
      !Array.isArray(step.tools) ||
      step.tools.length !== 0 ||
      (step.consult !== undefined &&
        (!step.needs.length ||
          peers.length < 1 ||
          peers.length > 4 ||
          peers.some((role) => !isRole(role) || role === step.owner) ||
          new Set(peers).size !== peers.length))
    )
      return "An assignment has an invalid role, dependency, tool or scope.";
    ids.add(step.id);
    graph.push(step as Step);
  }
  const end = graph.at(-1);
  if (end?.owner !== "Director" || !end.needs.length)
    return "The final assignment must give the Director completed work to synthesize.";
  const closure = new Set(end.needs);
  for (const step of graph.slice(0, -1).reverse())
    if (closure.has(step.id)) for (const id of step.needs) closure.add(id);
  if (closure.size !== graph.length - 1)
    return "Every assignment must contribute to the final decision.";
  if (
    !["Writer", "Critic"].every((role) =>
      graph.some((step) => step.owner === role && !step.needs.length),
    )
  )
    return "Writer and Critic require separate independent starting assignments.";
  if (!graph.slice(0, -1).some((step) => step.consult))
    return "Choose one dependent assignment that needs a specific teammate’s advice.";
  const retained = retainTeamWork(previous, graph, done);
  const cost = graph.reduce((sum, step) => sum + (retained[step.id] ? 0 : step.consult ? 3 : 1), 0);
  if (cost > remaining) return "The graph and its consultations exceed the remaining allowance.";
  return graph;
}

/** Keep only assignments whose own contract and entire causal prefix still match. */
export function retainTeamWork(previous: Step[], next: Step[], done: Record<string, string>) {
  const saved: Record<string, string> = {};
  const old = new Map(previous.map((step) => [step.id, step]));
  for (const step of next) {
    const event = done[step.id];
    const before = old.get(step.id);
    if (
      event &&
      before &&
      before.owner === step.owner &&
      JSON.stringify(before.consult) === JSON.stringify(step.consult) &&
      before.deliverable === step.deliverable &&
      before.criteria === step.criteria &&
      step.needs.length === before.needs.length &&
      step.needs.every((id) => before.needs.includes(id) && !!saved[id])
    )
      saved[step.id] = event;
  }
  return saved;
}
