/** Scripted lab operations only. Attempt numbers are scoped to one fresh profile. */
export type Fault = "before" | "after";
export type Action =
  | { op: "submit"; task: string; dependsOn?: number; loseAck?: boolean }
  | { op: "batch"; attempt: number; seq: number; text: string; fault?: Fault }
  | { op: "steer"; attempt: number; text: string }
  | { op: "complete"; attempt: number; fault?: Fault }
  | { op: "unavailable" }
  | { op: "acceptDuplicateRisk"; attempt: number }
  | { op: "authorize"; attempt: number }
  | { op: "stop"; task: string; state: "paused" | "cancelled" }
  | { op: "recover" }
  | { op: "idle" }
  | { op: "read"; after?: number; limit?: number }
  | { op: "crash" };
export type Snapshot = {
  partialAttempts: number[];
  blocked: boolean;
  error: "storage" | null;
  cursor: number;
  transcript: string[];
  uncertain: number[];
  results: number[];
  paused: string[];
  cancelled: string[];
  stale: string[];
  queued: string[];
  held: string[];
  corrections: string[];
};
export type Signal =
  | { kind: "request"; task: string; attempt: number }
  | { kind: "snapshot"; view: Snapshot }
  | { kind: "barrier" };
