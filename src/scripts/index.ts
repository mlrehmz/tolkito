import type { Lines, ScriptAction, ScriptView, Section } from "./types.ts";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}
function fields(value: Record<string, unknown>, ...names: string[]) {
  return (
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}
function text(value: unknown, maximum = 1024, allowEmpty = false): value is string {
  return (
    typeof value === "string" &&
    (allowEmpty || !!value.trim()) &&
    !value.includes("\0") &&
    Buffer.byteLength(value) <= maximum &&
    Buffer.from(value).toString() === value
  );
}
function revision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function section(value: unknown): value is Section {
  return value === "hook" || value === "body" || value === "ending";
}
function lines(value: unknown): value is Lines {
  return (
    record(value) &&
    fields(value, "hook", "body", "ending") &&
    Object.values(value).every((line) => text(line, 20000, true))
  );
}

/** Validate an exact finite creator action; never accept model-supplied extra fields. */
export function validScriptAction(action: unknown): action is ScriptAction {
  if (!record(action)) return false;
  if (action.kind === "create")
    return (
      fields(action, "kind", "decision", "lines", "reason") &&
      text(action.decision) &&
      lines(action.lines) &&
      text(action.reason)
    );
  if (!revision(action.base)) return false;
  switch (action.kind) {
    case "edit":
      return (
        fields(action, "kind", "base", "section", "text", "reason") &&
        section(action.section) &&
        text(action.text, 20000, true) &&
        text(action.reason)
      );
    case "propose":
      return (
        fields(action, "kind", "base", "section", "source", "reason") &&
        section(action.section) &&
        text(action.source) &&
        text(action.reason)
      );
    case "accept":
    case "reject":
    case "refresh":
      return (
        fields(action, "kind", "base", "proposal", "reason") &&
        text(action.proposal) &&
        text(action.reason)
      );
    case "restore":
      return (
        fields(action, "kind", "base", "revision", "reason") &&
        revision(action.revision) &&
        text(action.reason)
      );
    case "approve":
      return fields(action, "kind", "base");
    default:
      return false;
  }
}

/** Return a fresh projection, or undefined when the requested transition cannot be applied. */
export function revise(
  view: ScriptView,
  action: ScriptAction,
  event: string,
  origin?: { author: string; text: string },
): ScriptView | undefined {
  if (!validScriptAction(action)) return;
  if (action.kind === "create" && !view.history.length) {
    return {
      history: [
        {
          id: 1,
          parent: 0,
          lines: { ...action.lines },
          author: "creator",
          source: action.decision,
          reason: action.reason,
        },
      ],
      proposals: [],
      approved: [],
    };
  }
  const head = view.history.at(-1);
  if (!head || action.kind === "create" || !view.history.some((r) => r.id === action.base)) return;
  if (action.kind === "propose") {
    if (
      !origin ||
      !["Writer", "Editor"].includes(origin.author) ||
      !text(origin.text, 20000) ||
      view.proposals.some((p) => p.id === event)
    )
      return;
    return {
      ...view,
      proposals: [
        ...view.proposals,
        {
          id: event,
          base: action.base,
          section: action.section,
          text: origin.text,
          author: origin.author,
          source: action.source,
          reason: action.reason,
          status: "pending",
        },
      ],
    };
  }
  if (action.kind === "refresh") {
    const proposal = view.proposals.find((p) => p.id === action.proposal);
    if (
      action.base !== head.id ||
      !proposal ||
      proposal.status !== "pending" ||
      proposal.base >= head.id ||
      view.proposals.some((p) => p.id === event)
    )
      return;
    // Compare every intervening transition, not only final text: editing away and back is touched.
    const index = view.history.findIndex((r) => r.id === proposal.base);
    if (
      index < 0 ||
      view.history
        .slice(index + 1)
        .some(
          (r, offset) =>
            r.section === proposal.section ||
            r.lines[proposal.section] !== view.history[index + offset]?.lines[proposal.section],
        )
    )
      return;
    return {
      ...view,
      proposals: [
        ...view.proposals.map((p) =>
          p.id === proposal.id ? { ...p, status: "replaced" as const } : p,
        ),
        { ...proposal, id: event, base: head.id, from: proposal.id, reason: action.reason },
      ],
    };
  }
  if (action.kind === "reject") {
    const proposal = view.proposals.find((p) => p.id === action.proposal && p.status === "pending");
    if (!proposal) return;
    return {
      ...view,
      proposals: view.proposals.map((p) =>
        p.id === proposal.id
          ? { ...p, status: "rejected" as const, decision: { event, reason: action.reason } }
          : p,
      ),
    };
  }
  if (action.base !== head.id) return;
  if (action.kind === "edit")
    return {
      ...view,
      history: [
        ...view.history,
        {
          id: head.id + 1,
          parent: head.id,
          lines: { ...head.lines, [action.section]: action.text },
          author: "creator",
          reason: action.reason,
          source: event,
          section: action.section,
        },
      ],
    };
  if (action.kind === "accept") {
    const proposal = view.proposals.find((p) => p.id === action.proposal);
    if (proposal?.status !== "pending" || proposal.base !== head.id) return;
    return {
      ...view,
      history: [
        ...view.history,
        {
          id: head.id + 1,
          parent: head.id,
          lines: { ...head.lines, [proposal.section]: proposal.text },
          author: proposal.author,
          source: proposal.source,
          reason: action.reason,
          section: proposal.section,
        },
      ],
      proposals: view.proposals.map((p) =>
        p.id === proposal.id
          ? { ...p, status: "accepted" as const, decision: { event, reason: action.reason } }
          : p,
      ),
    };
  }
  if (action.kind === "restore") {
    const restored = view.history.find((r) => r.id === action.revision);
    if (!restored) return;
    return {
      ...view,
      history: [
        ...view.history,
        {
          id: head.id + 1,
          parent: head.id,
          lines: { ...restored.lines },
          author: "creator",
          reason: action.reason,
          source: event,
          restored: restored.id,
        },
      ],
    };
  }
  if (action.kind === "approve")
    return {
      ...view,
      approved: view.approved.includes(head.id) ? [...view.approved] : [...view.approved, head.id],
    };
  return;
}

/** Export only an approved historical revision, with exact section text and newline separators. */
export function spoken(view: ScriptView, revision: number): string | undefined {
  if (!view.approved.includes(revision)) return;
  const saved = view.history.find((r) => r.id === revision);
  if (saved) return [saved.lines.hook, saved.lines.body, saved.lines.ending].join("\n");
}
