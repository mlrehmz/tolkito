export type Scope = { project: string; timeline: string; room: string; thread: string };
export type Command = { id: string; scope: Scope; expected: number };
export type Request =
  | { op: "open" }
  | ({ op: "post"; text: string } & Command)
  | ({ op: "delete"; event: string; confirm: true } & Command)
  | { op: "preview"; scope: Scope; event: string }
  | { op: "read"; scope: Scope; before?: number; limit?: number }
  | { op: "backup"; destination: string };
export type Message = { event: string; cursor: number; sender: string; text: string };
export type Result =
  | { kind: "room"; scope: Scope; cursor: number }
  | { kind: "receipt"; event: string; cursor: number }
  | { kind: "page"; messages: Message[]; cursor: number }
  | { kind: "impact"; event: string; activeCopies: number; backupRetention: "possible" }
  | { kind: "backup" }
  | { kind: "error"; code: "invalid" | "denied" | "conflict" | "unavailable" };
