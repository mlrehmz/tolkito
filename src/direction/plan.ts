import type { Role } from "../agents/index.ts";

export type Step = {
  id: string;
  owner: Role;
  deliverable: string;
  criteria: string;
  needs: string[];
  tools: [];
  limit: 1;
  consult?: Role | Role[];
};

/** A detached finite debate template; callers may omit the final optional critique. */
export function shorts(): Step[] {
  return [
    step("writer", "Writer", "Independent concept", "Address the frozen brief", []),
    step(
      "critic",
      "Critic",
      "Independent assessment",
      "Assess the frozen brief without a peer draft",
      [],
    ),
    step("objection", "Critic", "Targeted objection", "Give evidence, consequence and a remedy", [
      "writer",
      "critic",
    ]),
    step("defense", "Writer", "Reasoned response", "Address the specific objection", ["objection"]),
    step("revision", "Writer", "Attributed revision", "Apply or explain declined feedback", [
      "defense",
    ]),
    step(
      "followup",
      "Critic",
      "Final material critique",
      "Address only unresolved material issues",
      ["revision"],
    ),
    step("decision", "Director", "Creative decision", "Explain the rationale and retain dissent", [
      "revision",
      "followup",
    ]),
  ];
}

/** Validate untrusted proposals before they can become executable plans. */
export function validatePlan(input: unknown): Step[] | string {
  if (!Array.isArray(input) || input.length < 6 || input.length > 7) {
    return "Plan must contain the six required stages and optional followup";
  }
  if (
    Array.from(input).some((value) => !value || typeof value !== "object" || Array.isArray(value))
  ) {
    return "Each stage must be an object";
  }
  const inputSteps = input as Step[];
  const template = shorts();
  const seen = new Set<string>();
  for (const candidate of inputSteps) {
    if (
      Object.keys(candidate).some(
        (key) =>
          !["id", "owner", "deliverable", "criteria", "needs", "tools", "limit"].includes(key),
      )
    ) {
      return "Unknown stage field";
    }
    if (
      typeof candidate.deliverable !== "string" ||
      !candidate.deliverable.trim() ||
      typeof candidate.criteria !== "string" ||
      !candidate.criteria.trim() ||
      [candidate.criteria, candidate.deliverable].some(
        (value) =>
          value.includes("\0") ||
          Buffer.from(value).toString() !== value ||
          Buffer.byteLength(value) > 1024,
      )
    ) {
      return "Each stage needs a deliverable and completion criteria";
    }
    if (candidate.limit !== 1 || !Array.isArray(candidate.tools) || candidate.tools.length !== 0) {
      return "Stages permit one execution and no tools";
    }
    const expected = template.find((stage) => stage.id === candidate.id);
    if (!expected || seen.has(candidate.id)) return "Unknown or duplicate stage";
    if (candidate.owner !== expected.owner) return `Incorrect owner for ${candidate.id}`;
    seen.add(candidate.id);
  }
  if (template.some((stage) => stage.id !== "followup" && !seen.has(stage.id))) {
    return "Missing required stage";
  }
  for (const candidate of inputSteps) {
    if (
      !Array.isArray(candidate.needs) ||
      candidate.needs.some((id) => typeof id !== "string" || !seen.has(id)) ||
      new Set(candidate.needs).size !== candidate.needs.length
    ) {
      return `Invalid dependencies for ${candidate.id}`;
    }
    const expected = template.find((stage) => stage.id === candidate.id);
    if (!expected) return "Unknown stage";
    const required = expected.needs.filter((id) => id !== "followup" || seen.has(id));
    if (required.some((id) => !candidate.needs.includes(id))) {
      return `Missing prerequisite for ${candidate.id}`;
    }
    if ((candidate.id === "writer" || candidate.id === "critic") && candidate.needs.length) {
      return "Initial proposals must remain independent";
    }
    // The mandatory debate chain gives every later stage a fixed position.
    // A reference to the same or a later position would close a cycle.
    const position = template.findIndex((stage) => stage.id === candidate.id);
    if (candidate.needs.some((id) => template.findIndex((stage) => stage.id === id) >= position)) {
      return "Plan dependencies contain a cycle";
    }
  }
  return template.flatMap((expected) => {
    const found = inputSteps.find((candidate) => candidate.id === expected.id);
    return found
      ? [step(found.id, found.owner, found.deliverable, found.criteria, [...found.needs])]
      : [];
  });
}

/** Preserve completed work only while its own contract and every prerequisite remain valid. */
export function retained(previous: Step[], next: Step[], completed: string[]): string[] {
  const before = validatePlan(previous);
  const after = validatePlan(next);
  if (typeof before === "string" || typeof after === "string") return [];
  const kept = new Set<string>();
  for (const stage of after) {
    const old = before.find((candidate) => candidate.id === stage.id);
    if (
      old &&
      completed.includes(stage.id) &&
      stage.needs.every((id) => kept.has(id)) &&
      old.owner === stage.owner &&
      old.deliverable === stage.deliverable &&
      old.criteria === stage.criteria &&
      old.needs.length === stage.needs.length &&
      old.needs.every((id) => stage.needs.includes(id))
    )
      kept.add(stage.id);
  }
  return [...kept];
}

function step(
  id: string,
  owner: Role,
  deliverable: string,
  criteria: string,
  needs: string[],
): Step {
  return { id, owner, deliverable, criteria, needs, tools: [], limit: 1 };
}
