import { apply, type Studio } from "./index.ts";

/** Only a validated plan may reach brief review. No provider output can approve itself. */
export function proposal(state: Studio, answer: string) {
  let plan: unknown = null;
  if (Buffer.byteLength(answer) <= 12000) {
    try {
      const fenced = state.team ? /^```(?:json)?\s*([\s\S]+?)\s*```$/iu.exec(answer) : null;
      plan = JSON.parse(fenced?.[1] ?? answer);
    } catch {
      /* Report malformed output through the same repair counter. */
    }
  }
  if (!apply(state, { kind: "plan", plan, reason: "Director proposal" }))
    throw Error("Planner out of scope");
  if (state.failures > 0 && state.failures < 3 && state.view.used < state.view.limit) {
    state.repair = state.view.status;
    state.approved = "planner";
    state.view.status = "Active";
  }
}
export function compare(answer: string, previous: string) {
  if (previous.trim() === answer) return "repeat";
  const normalize = (value: string) => value.toLowerCase().replace(/[\p{P}\s]+/gu, "");
  return normalize(previous) === normalize(answer) ? "similar" : "distinct";
}

/** A speaker may offer work. Only a later creator action can invite it. */
export function assess(
  state: Studio,
  stage: string,
  event: string,
  answer: string | undefined,
  previous: string[],
) {
  if (!answer) {
    state.view.status = "Missing or oversized result. Resolve manually.";
    return;
  }
  const comparisons = previous.map((text) => compare(answer, text));
  if (comparisons.includes("repeat")) {
    state.view.status = "Exact repetition. Resolve manually.";
    return;
  }
  const role = state.view.plan.find((step) => step.id === stage)?.owner;
  const offer = answer.match(/^Volunteer:[ \t]*(.+)$/im)?.[1]?.trim();
  if (role && offer && Buffer.byteLength(offer) <= 1024) {
    state.volunteers ??= [];
    state.volunteers.push({ stage, role, text: offer });
  }
  state.done[stage] = event;
  return comparisons.includes("similar");
}
