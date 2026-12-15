import type { Role } from "../agents/index.ts";
import type { Step } from "./plan.ts";
export type Brief = { format: string; intent: string; audience: string; constraints: string };
export type Mode = "collaborative" | "supervised" | "autonomous";
export type DirectionAction =
  | { kind: "brief"; brief: Brief; limit: number }
  | { kind: "mode"; mode: Mode }
  | { kind: "plan"; plan: unknown; reason: string }
  | { kind: "template" }
  | { kind: "propose" | "team" }
  | { kind: "subscribe"; role: Role; stage: string }
  | {
      kind: "respond";
      role: Role;
      stage: string;
      trigger: "challenge" | "coaching" | "volunteer";
      text: string;
    }
  | { kind: "accept" | "reject" | "discuss"; id: string }
  | { kind: "resolve" | "issue"; text: string }
  | {
      kind: "invite";
      role: Role;
      trigger: "subscription" | "volunteer" | "challenge" | "coaching" | "specialist";
      text: string;
    };
export type DirectionView = {
  brief: Brief;
  mode: Mode;
  revision: number;
  used: number;
  limit: number;
  status: string;
  canInvite: boolean;
  offers?: { stage: string; role: Role; text: string }[];
  pending?: { gate: string; id: string; label: string; preview: string };
  plan: Step[];
};
