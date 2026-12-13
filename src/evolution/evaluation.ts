import { type BehaviorPin, isRole, type Role } from "../agents/index.ts";
import type { Pair } from "./types.ts";
export type Choice = "A" | "B" | "Tie" | "Neither";
export type Judgment = {
  choice: Choice;
  dimensions: [Choice, Choice, Choice, Choice];
  note: string;
  hardFailure: boolean;
};
export type EvaluationAction =
  | { kind: "start"; id: string }
  | ({ kind: "judge"; id: string; caseId: string } & Judgment)
  | { kind: "promote"; id: string; base: number; candidate: number; reason: string }
  | {
      kind: "activate" | "restore";
      role: Role;
      version: number;
      expected: number;
      reason: string;
    }
  | {
      kind: "recommend";
      role: Role;
      version: number;
      expected: number;
      reason: string;
      source?: string;
    }
  | { kind: "quarantine" | "dispute"; role: Role; version: number; reason: string };
export type Case = { id: string; reverse: boolean; judgment?: Judgment };
export type BlindCase = { id: string; input: string; a: string; b: string; judged: boolean };
export type EvidenceReport = {
  cases: (Pair & { judgment: Judgment; variantChoice: Choice })[];
  wins: number;
  losses: number;
  ties: number;
  neither: number;
  hardFailures: number;
};
function identifier(input: unknown): input is string {
  return typeof input === "string" && /^[a-z0-9_-]{1,128}$/i.test(input);
}
const choices = ["A", "B", "Tie", "Neither"];
function revision(value: unknown) {
  return Number.isSafeInteger(value) && Number(value) > 0;
}
export function validEvaluation(value: unknown): value is EvaluationAction {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
    return false;
  const a = value as Record<string, unknown>;
  const exact = (...keys: string[]) =>
    Reflect.ownKeys(a).length === keys.length && keys.every((k) => Object.hasOwn(a, k));
  const short = (v: unknown, required = true) =>
    typeof v === "string" &&
    (!required || !!v.trim()) &&
    Buffer.byteLength(v) <= 2048 &&
    !v.includes("\0") &&
    Buffer.from(v).toString() === v;
  switch (a.kind) {
    case "start":
      return exact("kind", "id") && identifier(a.id);
    case "judge":
      return (
        exact("kind", "id", "caseId", "choice", "dimensions", "note", "hardFailure") &&
        identifier(a.id) &&
        identifier(a.caseId) &&
        choices.includes(a.choice as string) &&
        Array.isArray(a.dimensions) &&
        a.dimensions.length === 4 &&
        Array.from(a.dimensions).every((d) => choices.includes(d)) &&
        short(a.note, false) &&
        typeof a.hardFailure === "boolean"
      );
    case "promote":
      return (
        exact("kind", "id", "base", "candidate", "reason") &&
        identifier(a.id) &&
        revision(a.base) &&
        revision(a.candidate) &&
        short(a.reason)
      );
    case "activate":
    case "restore":
    case "recommend":
      return (
        (exact("kind", "role", "version", "expected", "reason") ||
          (a.kind === "recommend" &&
            exact("kind", "role", "version", "expected", "reason", "source") &&
            identifier(a.source))) &&
        isRole(a.role) &&
        revision(a.version) &&
        revision(a.expected) &&
        short(a.reason)
      );
    case "quarantine":
    case "dispute":
      return (
        exact("kind", "role", "version", "reason") &&
        isRole(a.role) &&
        revision(a.version) &&
        short(a.reason)
      );
    default:
      return false;
  }
}
export function blind(pairs: Pair[], cases: Case[]): BlindCase[] {
  return cases.flatMap((sample, index) => {
    const pair = pairs[index];
    return pair
      ? [
          {
            id: sample.id,
            input: pair.input,
            a: sample.reverse ? pair.variant : pair.baseline,
            b: sample.reverse ? pair.baseline : pair.variant,
            judged: !!sample.judgment,
          },
        ]
      : [];
  });
}
export function report(pairs: Pair[], cases: Case[]): EvidenceReport | undefined {
  if (!pairs.length || pairs.length !== cases.length || cases.some((c) => !c.judgment)) return;
  const reports: EvidenceReport = {
    cases: [],
    wins: 0,
    losses: 0,
    ties: 0,
    neither: 0,
    hardFailures: 0,
  };
  for (let i = 0; i < cases.length; i++) {
    const entry = cases[i],
      pair = pairs[i];
    if (!entry?.judgment || !pair || pair.error) return;
    const judgment = entry.judgment;
    const variantChoice = entry.reverse ? "A" : "B";
    reports.cases.push({ ...pair, judgment, variantChoice });
    if (judgment.hardFailure) reports.hardFailures++;
    if (judgment.choice === "Neither") reports.neither++;
    else if (judgment.choice === "Tie") reports.ties++;
    else if (judgment.choice === variantChoice) reports.wins++;
    else reports.losses++;
  }
  return reports;
}
export function available(report: EvidenceReport) {
  return report.wins > 0 && report.hardFailures === 0 && report.neither === 0;
}
export type Release = {
  pin: BehaviorPin;
  previous: BehaviorPin;
  study: string;
  reason: string;
  event: string;
  scope: string;
};

export const recoveryComponents = [
  "persona",
  "instructions",
  "strategies",
  "examples",
  "skills",
  "validatedLessons",
] as const;
export type RecoveryComponent = (typeof recoveryComponents)[number];
export function recoverySelection(value: unknown): value is RecoveryComponent[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= recoveryComponents.length &&
    new Set(value).size === value.length &&
    Array.from(value).every((v) => recoveryComponents.includes(v))
  );
}
