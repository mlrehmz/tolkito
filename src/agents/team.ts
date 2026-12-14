import type { BehaviorPin, Role } from "./index.ts";
export type Agent = Readonly<{ name: Role; identity: string; description: string }>;

export const agents: readonly Agent[] = [
  {
    name: "Writer",
    identity: "agent-writer",
    description: "Develops concepts and revises creative work.",
  },
  {
    name: "Critic",
    identity: "agent-critic",
    description: "Tests audience effect, coherence, and claims.",
  },
  {
    name: "Interviewer",
    identity: "agent-interviewer",
    description: "Clarifies intent, format, audience, and constraints.",
  },
  {
    name: "Director",
    identity: "agent-director",
    description: "Coordinates work and helps resolve disagreements.",
  },
  {
    name: "Editor",
    identity: "agent-editor",
    description: "Protects continuity and reconciles revisions.",
  },
];

/** Keep a compact roster in the frozen prompt, including for pre-roster profiles. */
export const roster =
  "Team: Writer drafts, Critic tests claims, Interviewer clarifies, Director coordinates, Editor revises. Speak only as yourself. Credit supplied work. Never invent teammates' replies.";

export function teamBrief(identity: BehaviorPin, invited: Role[], independent: boolean) {
  const lines = [identity.brief];
  if (!identity.brief.includes(roster)) lines.push(roster);
  if (invited.length > 1) lines.push(`Invited: ${invited.join(", ")}.`);
  if (independent) lines.push("Work independently. Do not infer other proposals.");
  return lines.join("\n");
}
