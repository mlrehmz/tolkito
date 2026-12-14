export type Section = "hook" | "body" | "ending";
export type Lines = Record<Section, string>;
export type Revision = {
  id: number;
  parent: number;
  lines: Lines;
  author: string;
  reason: string;
  source: string;
  restored?: number;
  section?: Section;
  merge?: {
    timeline: string;
    revision: number;
    sections: Partial<Record<Section, { author: string; revision: number }>>;
  };
};
export type Proposal = {
  id: string;
  base: number;
  section: Section;
  text: string;
  author: string;
  source: string;
  reason: string;
  status: "pending" | "accepted" | "rejected" | "replaced";
  from?: string;
  decision?: { event: string; reason: string };
};
export type ScriptView = { history: Revision[]; proposals: Proposal[]; approved: number[] };
export type ScriptAction =
  | { kind: "create"; decision: string; lines: Lines; reason: string }
  | { kind: "edit"; base: number; section: Section; text: string; reason: string }
  | { kind: "propose"; base: number; section: Section; source: string; reason: string }
  | { kind: "accept" | "reject" | "refresh"; base: number; proposal: string; reason: string }
  | { kind: "restore"; base: number; revision: number; reason: string }
  | { kind: "approve"; base: number };
