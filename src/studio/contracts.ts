import type { pin, Role } from "../agents/index.ts";
import type { CompiledContext } from "../context/compiler.ts";
import type { MemoryAction, MemoryView } from "../context/types.ts";
import type { DirectionAction, DirectionView } from "../direction/types.ts";

export type { Role };
export type Scope = { project: string; timeline: string; room: string; thread: string };
export type Command = { id: string; scope: Scope; expected: number };

import type {
  BlindCase,
  EvaluationAction,
  EvidenceReport,
  RecoveryComponent,
} from "../evolution/evaluation.ts";
import type { Action, EvolutionView, Study } from "../evolution/types.ts";
import type { Revision, ScriptAction, ScriptView, Section } from "../scripts/types.ts";
import type { releaseView, restoreOptions } from "../store/evaluation.ts";
import type { Timeline } from "../timelines/index.ts";
export type Request =
  | { op: "timelines"; scope: Scope }
  | { op: "compare"; scope: Scope; source: string }
  | ({ op: "fork"; name: string; cutoff: number } & Command)
  | ({ op: "merge"; review: string; sections: Section[]; reason: string; confirm: true } & Command)
  | ({ op: "revokeTimeline"; source: string; confirm: true } & Command)
  | { op: "capabilities" }
  | { op: "layout"; settings: string }
  | ({ op: "evaluate"; action: EvaluationAction } & Command)
  | { op: "evaluation"; id: string; scope: Scope }
  | { op: "releases"; scope: Scope }
  | {
      op: "restorePreview";
      scope: Scope;
      role: Role;
      version: number;
      components?: RecoveryComponent[];
    }
  | ({ op: "evolve"; action: Action } & Command)
  | { op: "experiments"; scope: Scope }
  | ({ op: "script"; action: ScriptAction } & Command)
  | { op: "export"; scope: Scope; revision: number }
  | ({ op: "memory"; action: MemoryAction } & Command)
  | ({ op: "direct"; action: DirectionAction } & Command)
  | { op: "open"; timeline?: string }
  | { op: "feed"; scope: Scope; after: number }
  | ({ op: "pauseRoom" } & Command)
  | ({ op: "resumeRoom" } & Command)
  | ({
      op: "send";
      revisionOf?: string;
      text: string;
      dependsOn?: string;
      recipients?: Role[];
      replyTo?: string;
      independent?: boolean;
    } & Command)
  | ({ op: "stop" | "pause" | "cancel" | "resume" | "confirm"; task: string } & Command)
  | ({ op: "steer"; task: string; text: string } & Command)
  | ({ op: "post"; text: string; revisionOf?: string } & Command)
  | ({ op: "delete"; event: string; confirm: true } & Command)
  | { op: "preview"; scope: Scope; event: string }
  | { op: "read"; scope: Scope; before?: number; limit?: number }
  | { op: "backup"; destination: string };
export type Message = { event: string; cursor: number; sender: string; text: string };
export type SectionOrigins = Record<Section, { author: string; revision: number }>;
export type Result =
  | { kind: "timelines"; items: Timeline[] }
  | {
      kind: "comparisonView";
      sourceOrigins: SectionOrigins;
      targetOrigins: SectionOrigins;
      source: Revision;
      target: Revision;
      sourceHead: number;
      targetHead: number;
      review: string;
    }
  | { kind: "blind"; id: string; cases: BlindCase[] }
  | { kind: "revealed"; study: Study; report: EvidenceReport; current: number; eligible: boolean }
  | { kind: "releases"; view: ReturnType<typeof releaseView> }
  | { kind: "restorePreview"; view: NonNullable<ReturnType<typeof restoreOptions>> }
  | { kind: "experiments"; view: EvolutionView }
  | { kind: "export"; revision: number; text: string }
  | {
      kind: "capabilities";
      writer: boolean;
      peerTools?: true;
      trial?: string;
      readOnly?: true;
      settings?: string;
    }
  | { kind: "layout" }
  | { kind: "feed"; cursor: number; events: FeedEvent[] }
  | { kind: "room"; scope: Scope; cursor: number }
  | {
      kind: "receipt";
      event: string;
      cursor: number;
      stoppedTasks?: string[];
      stoppedStudies?: string[];
    }
  | { kind: "page"; messages: Message[]; cursor: number }
  | { kind: "impact"; event: string; activeCopies: number; backupRetention: "possible" }
  | { kind: "backup" }
  | { kind: "error"; code: "invalid" | "denied" | "conflict" | "unavailable" };
export type FeedEvent = {
  script?: ScriptView;
  memory?: MemoryView;
  direction?: DirectionView;
  event: string;
  cursor: number;
  type: string;
  task?: string;
  attempt?: string;
  text?: string;
  sequence?: number;
  tokens?: number;
  generation?: Generation;
  sender?: string;
  revisionOf?: string;
  independent?: boolean;
  recipients?: Role[];
  peerFrom?: Role;
  role?: Role;
  replyTo?: string;
  trigger?: string;
  behaviorVersion?: number;
  at?: number;
  message?: string;
  thread?: string;
};
export type Generation = {
  handoffBrief?: string;
  scriptBase?: number;
  evidence?: Omit<CompiledContext, "text">;
  model: string;
  brief: string;
  input: string;
  owner: Role;
  pin?: ReturnType<typeof pin>;
  trigger?: string;
  independent?: boolean;
  sources?: string[];
  rationale?: string;
  behavior: number;
  skills: 1;
  maxTokens: number;
  scope: Scope;
  target: number;
};
