import type { BehaviorPin, Role } from "../agents/index.ts";
export type Plan = {
  target: string;
  protected: string;
  constraints: string;
  decision: string;
  model: string;
  inputs: string[];
  limit: number;
};
export type Proposal = {
  kind: "propose";
  role: Role;
  base: number;
  author: string;
  evidence: string[];
  hypothesis: string;
  counterexample: string;
  risk: string;
  field: "instruction" | "persona" | "skill" | "lesson";
  before: string;
  after: string;
  budget: number;
  plan: Plan;
};
export type Action =
  | Proposal
  | { kind: "observe"; source: string; tactic: string }
  | { kind: "authorize"; id: string; identity: boolean }
  | { kind: "run" | "dispose"; id: string };
export type Candidate = {
  id: string;
  proposal: Proposal;
  baseline: BehaviorPin;
  variant: BehaviorPin;
  warnings: string[];
  cost: number;
};
export type Pair = {
  attemptIds?: string[];
  elapsedMs?: number;
  input: string;
  baseline: string;
  variant: string;
  tokens: [number, number];
  error?: string;
};
export type Study = Candidate & {
  configuration: {
    tasteCursor: number;
    profile: "excluded";
    runtime: string;
    maxTokens: number;
    policy: number;
    settings: string;
  };
  consent?: { event: string; identity: boolean };

  status: "proposed" | "authorized" | "running" | "sealed" | "failed" | "disposed";
  reason?: string;
  attempts: number;
};
export type EvolutionView = {
  blindIds?: string[];
  observations: { source: string; role: Role; tactic: string }[];
  studies: Study[];
  stable: BehaviorPin[];
};
