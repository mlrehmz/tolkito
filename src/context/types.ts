export type Evidence = {
  id: string;
  revision: number;
  scope: string;
  cursor: number;
  text: string;
  kind: "instruction" | "summary" | "original" | "reference" | "preference" | "taste" | "skill";
  section: string;
  links: string[];
  dependencies: Record<string, number>;
  localOnly: boolean;
  disputed: boolean;
  counterexample?: string;
  uncertainty?: string;
};
export type MemoryAction =
  | {
      kind: "save";
      id: string;
      source: Evidence["kind"];
      section: string;
      text: string;
      links: string[];
      uncertainty?: string;
      counterexample?: string;
    }
  | { kind: "remove"; id: string; confirm: true }
  | { kind: "settings"; explore: boolean; optOut: boolean; followUp: boolean };
export type MemoryView = {
  sources: Evidence[];
  explore: boolean;
  optOut: boolean;
  followUp: boolean;
};
