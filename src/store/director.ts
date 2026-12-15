import type { Studio } from "../direction/index.ts";
import type { Task } from "./turns.ts";

export function isStatusQuestion(text: string) {
  if (Buffer.byteLength(text) > 400) return false;
  const question = text
    .replace(/^\s*@[a-z]+\b[, ]*/i, "")
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[?!. ]+$/u, "");
  // Match whole operational requests. A phrase inside a creative brief is content.
  return [
    /^(?:are you (?:working|busy)(?: right now)?|what(?:['’]?s| is| the hell is) going on|what are you working on|any (?:updates|progress)|who is working)$/iu,
    /^(?:i can['’]t see (?:the |team )?progress[.!?, ]+)?what are you doing right now$/iu,
    /^(?:please |can you |could you |i can['’]t )?(?:see|show|check) (?:me )?(?:the |team |the team['’]s )?progress$/iu,
    /^(?:do i (?:have|need) to prompt (?:them|each agent) one by one(?: or will you delegate (?:the work )?automatically)?|(?:will you |can you )?delegate (?:the work )?automatically)$/iu,
    /^(?:(?:please )?alert me (?:when|once) (?:you finish|you['’]re done|it['’]s done)|when you finish,? alert me)$/iu,
  ].some((pattern) => pattern.test(question));
}

export function directorStatus(state: Studio | undefined, tasks: Task[], recipient?: string) {
  const activity = recipient
    ? tasks.filter(
        (task) =>
          task.identity?.role === recipient &&
          !task.afterStop &&
          !["completed", "cancelled", "stale"].includes(task.state),
      )
    : [];
  const personal = recipient
    ? [
        activity.length
          ? `${recipient} · ${activity.map((task) => task.state).join(", ")}.`
          : `${recipient} has no active assignment.`,
      ]
    : [];
  if (!state) {
    return [
      ...personal,
      "No team plan is running. Open Brief & plan, enter your brief, select Use brief, then accept it to start the Writer and Critic.",
    ].join("\n\n");
  }
  const recorded = state.view.plan.filter((step) => state.done[step.id]);
  const outstanding = tasks.filter(
    (task) => (task.stage || task.invitation) && !task.afterStop && task.state !== "stale",
  );
  return [
    ...personal,
    `Team plan: ${state.view.status}.`,
    ...(recorded.length
      ? [`Completed: ${recorded.map((step) => `${step.owner} · ${step.deliverable}`).join("; ")}.`]
      : ["No team contributions have been recorded for this plan."]),
    ...outstanding.map(
      (task) =>
        `${task.identity?.role ?? "Team"} · ${task.trigger ?? "contribution"}: ${task.state}.`,
    ),
    state.view.pending
      ? `Next decision: ${state.view.pending.label}. Open Brief & plan to review it.`
      : "New contributions appear in the Shared room as they are recorded.",
  ].join("\n\n");
}
