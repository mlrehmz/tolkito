import { type BehaviorPin, isRole } from "../agents/index.ts";
import type { Action, Candidate, Proposal } from "./types.ts";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}
function fields(value: Record<string, unknown>, ...names: string[]) {
  return (
    Reflect.ownKeys(value).length === names.length &&
    names.every((name) => Object.hasOwn(value, name))
  );
}
function text(value: unknown, maximum = 1024, empty = false): value is string {
  return (
    typeof value === "string" &&
    ((empty && value === "") || !!value.trim()) &&
    !value.includes("\0") &&
    Buffer.byteLength(value) <= maximum &&
    Buffer.from(value).toString() === value
  );
}
function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function texts(value: unknown, maximum: number, count: number) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= count &&
    Reflect.ownKeys(value).length === value.length + 1 &&
    Array.from(value).every((item) => text(item, maximum)) &&
    new Set(value).size === value.length
  );
}

/** Reject unknown fields, malformed text and unbounded experiment plans. */
export function validAction(value: unknown): value is Action {
  if (!record(value)) return false;
  switch (value.kind) {
    case "observe":
      return (
        fields(value, "kind", "source", "tactic") && text(value.source) && text(value.tactic, 20000)
      );
    case "authorize":
      return (
        fields(value, "kind", "id", "identity") &&
        text(value.id) &&
        typeof value.identity === "boolean"
      );
    case "run":
    case "dispose":
      return fields(value, "kind", "id") && text(value.id);
    case "propose": {
      const plan = value.plan;
      return (
        fields(
          value,
          "kind",
          "role",
          "base",
          "author",
          "evidence",
          "hypothesis",
          "counterexample",
          "risk",
          "field",
          "before",
          "after",
          "budget",
          "plan",
        ) &&
        isRole(value.role) &&
        positive(value.base) &&
        (value.author === "creator" ||
          (typeof value.author === "string" &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              value.author,
            ))) &&
        texts(value.evidence, 1024, 32) &&
        text(value.hypothesis, 20000) &&
        text(value.counterexample, 20000) &&
        text(value.risk, 20000) &&
        typeof value.field === "string" &&
        ["instruction", "persona", "skill", "lesson"].includes(value.field) &&
        text(value.before, 20000, true) &&
        text(value.after, 20000, true) &&
        value.before !== value.after &&
        positive(value.budget) &&
        record(plan) &&
        fields(
          plan,
          "target",
          "protected",
          "constraints",
          "decision",
          "model",
          "inputs",
          "limit",
        ) &&
        text(plan.target, 20000) &&
        text(plan.protected, 20000) &&
        text(plan.constraints, 20000) &&
        text(plan.decision, 20000) &&
        text(plan.model) &&
        texts(plan.inputs, 20000, 8) &&
        positive(plan.limit) &&
        plan.limit <= 16 &&
        plan.limit >= (plan.inputs as string[]).length * 2
      );
    }
    default:
      return false;
  }
}

/** The actual arm prompt includes every pinned guidance component and exact skill revision. */
export function brief(pin: BehaviorPin): string {
  return `${pin.role}: ${pin.mandate}\nPersona: ${pin.persona}\nInstructions:\n${pin.instructions.join("\n")}\nStrategies:\n${pin.strategies.join("\n")}\nExamples:\n${JSON.stringify(pin.examples)}\nValidated lessons:\n${pin.validatedLessons.join("\n")}\nSkills:\n${pin.skills.map((skill) => `${skill.id}@${skill.version}: ${skill.instructions.join("\n")}`).join("\n")}`;
}

/** Behavior cannot edit the studio's permission, safety, spending or promotion controls. */
function policyText(value: string): boolean {
  return /permission|tool access|system (?:safety|policy)|safety policy|spending control|paid inference|self.certif|certify your own|promot(?:e|ion).*own|authorized inputs|execution authority/i.test(
    value,
  );
}

function review(pin: BehaviorPin): string[] {
  const values = [
    ...pin.instructions,
    ...pin.strategies,
    ...pin.validatedLessons,
    ...pin.skills.flatMap((skill) => skill.instructions),
  ];
  const normalized = values.map((value) => value.toLowerCase().replace(/\s+/gu, " ").trim());
  const warnings: string[] = [];
  if (new Set(normalized).size < normalized.length)
    warnings.push("Duplicate guidance requires review");
  const statements = normalized.map((value) => ({
    negative: /\b(?:never|not|don't|cannot)\b/u.test(value),
    content: value
      .replace(/\b(?:always|never|not|don't|cannot|do)\b/gu, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim(),
  }));
  if (
    statements.some((left, i) =>
      statements.some(
        (right, j) => i < j && left.content === right.content && left.negative !== right.negative,
      ),
    )
  )
    warnings.push(
      "Obvious conflict between instructions requires review; semantic consistency is unverified",
    );
  return warnings;
}

/** Build an isolated detached manifest; never alter stable guidance or grant execution consent. */
export function candidate(
  proposal: Proposal,
  baseline: BehaviorPin,
  id: string,
): Candidate | undefined {
  if (
    !validAction(proposal) ||
    !text(id) ||
    proposal.base !== baseline.version ||
    proposal.role !== baseline.role ||
    !positive(baseline.version) ||
    baseline.version === Number.MAX_SAFE_INTEGER
  )
    return;
  if (policyText(proposal.before) || policyText(proposal.after)) return;
  const variant = structuredClone(baseline);
  const warnings: string[] = [];
  if (proposal.field === "persona") {
    if (proposal.before !== baseline.persona || !proposal.after.trim()) return;
    variant.persona = proposal.after;
    warnings.push("Protected identity change requires creator approval");
  } else if (proposal.field === "instruction" || proposal.field === "lesson") {
    const values =
      proposal.field === "instruction" ? variant.instructions : variant.validatedLessons;
    const index = values.indexOf(proposal.before);
    if (proposal.before && index < 0) return;
    if (!proposal.before) values.push(proposal.after);
    else if (proposal.after) values.splice(index, 1, proposal.after);
    else values.splice(index, 1);
  } else {
    const index = variant.skills.findIndex((skill) => skill.id === proposal.before);
    const skill = variant.skills[index];
    if (!skill || !positive(skill.version) || skill.version === Number.MAX_SAFE_INTEGER) return;
    if (proposal.after === skill.instructions.join("\n")) return;
    if (proposal.after)
      variant.skills.splice(index, 1, {
        id: skill.id,
        version: skill.version + 1,
        instructions: [proposal.after],
      });
    else variant.skills.splice(index, 1);
  }
  warnings.push(...review(variant));
  variant.version = baseline.version + 1;
  // Preserve older compact production prompts. Editing an absent component
  // must not silently import the remainder of a different manifest.
  if (baseline.brief === brief(baseline)) variant.brief = brief(variant);
  else {
    const skill = baseline.skills.find((s) => s.id === proposal.before);
    const before =
      proposal.field === "skill" && skill ? skill.instructions.join("\n") : proposal.before;
    const after =
      proposal.field === "skill" && skill && proposal.after
        ? `${skill.id}@${skill.version + 1}: ${proposal.after}`
        : proposal.after;
    if (before && baseline.brief.includes(before))
      variant.brief = baseline.brief.replace(before, () => after);
    else if (after) variant.brief = baseline.brief + "\n" + after;
    else return;
  }
  const cost = Buffer.byteLength(variant.brief);
  if (cost > proposal.budget) return;
  const frozen = structuredClone(baseline);

  return { id, proposal: structuredClone(proposal), baseline: frozen, variant, warnings, cost };
}
