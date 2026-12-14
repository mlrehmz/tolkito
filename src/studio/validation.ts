import { isAbsolute } from "node:path";
import { isRole } from "../agents/index.ts";
import type { MemoryAction } from "../context/types.ts";
import { validAction } from "../direction/index.ts";
import { validAction as validExperiment } from "../evolution/candidate.ts";
import { recoverySelection, validEvaluation } from "../evolution/evaluation.ts";
import { validScriptAction } from "../scripts/index.ts";
import type { Request, Scope } from "./contracts.ts";

function validMemory(a: unknown): a is MemoryAction {
  if (!record(a)) return false;
  if (a.kind === "settings")
    return (
      only(a, "kind", "explore", "optOut", "followUp") &&
      [a.explore, a.optOut, a.followUp].every((v) => typeof v === "boolean")
    );
  if (!identifier(a.id) || Object.hasOwn(Object.prototype, a.id)) return false;
  if (a.kind === "remove") return only(a, "kind", "id", "confirm") && a.confirm === true;
  const short = (v: unknown) => typeof v === "string" && v.length <= 512 && !v.includes("\0");
  return (
    a.kind === "save" &&
    only(a, "kind", "id", "source", "section", "text", "links", "counterexample", "uncertainty") &&
    typeof a.source === "string" &&
    ["instruction", "summary", "original", "reference", "preference", "taste"].includes(a.source) &&
    short(a.section) &&
    typeof a.text === "string" &&
    !!a.text.trim() &&
    !a.text.includes("\0") &&
    Buffer.byteLength(a.text) <= 16000 &&
    Array.isArray(a.links) &&
    a.links.length <= 16 &&
    a.links.every(identifier) &&
    [a.counterexample, a.uncertainty].every((v) => v === undefined || short(v))
  );
}
type Fields = Record<string, unknown>;
function record(value: unknown): value is Fields {
  return (
    typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype
  );
}
function only(value: Fields, ...keys: string[]) {
  return Object.keys(value).every((key) => keys.includes(key));
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
function scope(value: unknown): value is Scope {
  return (
    record(value) &&
    only(value, "project", "timeline", "room", "thread") &&
    identifier(value.project) &&
    identifier(value.timeline) &&
    identifier(value.room) &&
    identifier(value.thread)
  );
}
function cursor(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function validLayout(settings: unknown): settings is string {
  if (
    typeof settings !== "string" ||
    Buffer.byteLength(settings) > 512 ||
    Buffer.from(settings).toString() !== settings
  )
    return false;
  try {
    const value: unknown = JSON.parse(settings);
    if (!record(value)) return false;
    const common = [
      "version",
      "project",
      "room",
      "draft",
      "order",
      "selected",
      "fraction",
      "theme",
      "face",
      "size",
      "alpha",
    ];
    const layoutKeys =
      value.version === 1
        ? [...common, "projectHeight"]
        : [
            ...common,
            "projectWidth",
            ...(Object.hasOwn(value, "contextWidth") ? ["contextWidth"] : []),
          ];
    if (!only(value, ...layoutKeys)) return false;
    const number = (v: unknown, min: number, max: number) =>
      typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
    return (
      (value.version === 1 || value.version === 2) &&
      typeof value.project === "boolean" &&
      typeof value.room === "boolean" &&
      typeof value.draft === "boolean" &&
      (value.room || value.draft) &&
      typeof value.order === "string" &&
      ["room", "draft"].includes(value.order) &&
      typeof value.selected === "string" &&
      ["room", "draft"].includes(value.selected) &&
      number(value.fraction, 0.35, 0.75) &&
      (value.version === 1
        ? number(value.projectHeight, 52, 2000)
        : number(value.projectWidth, 180, 300)) &&
      (value.version !== 2 ||
        value.contextWidth === undefined ||
        number(value.contextWidth, 320, 640)) &&
      typeof value.theme === "string" &&
      ["system", "light", "dark"].includes(value.theme) &&
      typeof value.face === "string" &&
      ["system-ui", "Georgia, serif"].includes(value.face) &&
      number(value.size, 100, 150) &&
      number(value.alpha, 70, 100)
    );
  } catch {
    return false;
  }
}
export function parseRequest(input: unknown): Request | { op: "capabilities" } | null {
  if (!record(input)) return null;
  const { op } = input;
  if (op === "capabilities" && only(input, "op")) return { op };
  if (op === "layout" && only(input, "op", "settings") && validLayout(input.settings))
    return { op, settings: input.settings };
  if (op === "open" && only(input, "op", "timeline") && identifier(input.timeline))
    return { op, timeline: input.timeline };
  if (op === "open" && only(input, "op")) return { op };
  if (
    op === "backup" &&
    only(input, "op", "destination") &&
    typeof input.destination === "string" &&
    isAbsolute(input.destination) &&
    !input.destination.includes("\0")
  )
    return { op, destination: input.destination };
  if (!scope(input.scope)) return null;
  const { id, expected, text } = input;
  const { project, timeline, room, thread } = input.scope;
  const target = { project, timeline, room, thread };
  if (op === "timelines" && only(input, "op", "scope")) return { op, scope: target };
  if (op === "compare" && only(input, "op", "scope", "source") && identifier(input.source))
    return { op, scope: target, source: input.source };
  if (op === "evaluation" && only(input, "op", "scope", "id") && identifier(id))
    return { op, scope: target, id };
  if (op === "releases" && only(input, "op", "scope")) return { op, scope: target };
  if (
    op === "restorePreview" &&
    only(input, "op", "scope", "role", "version", "components") &&
    isRole(input.role) &&
    cursor(input.version) &&
    input.version > 0 &&
    (input.components === undefined || recoverySelection(input.components))
  )
    return {
      op,
      scope: target,
      role: input.role,
      version: input.version,
      ...(input.components ? { components: input.components } : {}),
    };
  if (op === "experiments" && only(input, "scope", "op")) return { op, scope: target };
  if (
    op === "export" &&
    only(input, "op", "scope", "revision") &&
    cursor(input.revision) &&
    input.revision > 0
  )
    return { op, scope: target, revision: input.revision };
  if (op === "feed" && only(input, "op", "scope", "after") && cursor(input.after))
    return { op, scope: target, after: input.after };
  if (op === "read" && only(input, "op", "scope", "limit", "before")) {
    const { limit, before } = input;
    if (limit !== undefined && (!cursor(limit) || limit < 1 || limit > 100)) return null;
    if (before !== undefined && !cursor(before)) return null;
    return {
      op,
      scope: target,
      ...(limit === undefined ? {} : { limit }),
      ...(before === undefined ? {} : { before }),
    };
  }
  if (op === "preview" && identifier(input.event) && only(input, "op", "scope", "event"))
    return { op, scope: target, event: input.event };
  if (!identifier(id) || !cursor(expected)) return null;
  const base = { scope: target, id, expected };
  const keys = ["op", "scope", "id", "expected"];
  if (
    op === "fork" &&
    only(input, ...keys, "name", "cutoff") &&
    cursor(input.cutoff) &&
    typeof input.name === "string" &&
    input.name.trim() &&
    input.name.length <= 48 &&
    [...input.name].every((c) => c.charCodeAt(0) >= 32)
  )
    return { ...base, op, name: input.name.trim(), cutoff: input.cutoff };
  if (
    op === "revokeTimeline" &&
    only(input, ...keys, "source", "confirm") &&
    identifier(input.source) &&
    input.confirm === true
  )
    return { ...base, op, source: input.source, confirm: true };
  if (
    op === "merge" &&
    only(input, ...keys, "review", "sections", "reason", "confirm") &&
    input.confirm === true &&
    typeof input.review === "string" &&
    input.review.length <= 1024 &&
    typeof input.reason === "string" &&
    input.reason.trim() &&
    input.reason.length <= 512 &&
    Array.isArray(input.sections) &&
    input.sections.length > 0 &&
    input.sections.length <= 3 &&
    new Set(input.sections).size === input.sections.length &&
    input.sections.every((k) => ["hook", "body", "ending"].includes(k))
  )
    return {
      ...base,
      op,
      review: input.review,
      sections: input.sections,
      reason: input.reason,
      confirm: true,
    };
  if (
    op === "evaluate" &&
    only(input, "op", "scope", "id", "expected", "action") &&
    validEvaluation(input.action)
  )
    return { op, id, scope: target, expected, action: input.action };
  if (
    op === "evolve" &&
    only(input, "op", "scope", "id", "expected", "action") &&
    validExperiment(input.action)
  )
    return { op, id, scope: target, expected, action: input.action };
  if (
    op === "script" &&
    only(input, "op", "scope", "id", "expected", "action") &&
    validScriptAction(input.action)
  )
    return { op, id, scope: target, expected, action: input.action };
  if (
    op === "memory" &&
    only(input, "op", "scope", "id", "expected", "action") &&
    validMemory(input.action)
  )
    return { op, id, scope: target, expected, action: input.action };
  if (
    op === "direct" &&
    only(input, "op", "scope", "id", "expected", "action") &&
    validAction(input.action)
  )
    return { op, id, scope: target, expected, action: input.action };
  if ((op === "pauseRoom" || op === "resumeRoom") && only(input, "op", "scope", "id", "expected"))
    return { op, id, expected, scope: target };
  if (
    op === "delete" &&
    input.confirm === true &&
    identifier(input.event) &&
    only(input, "op", "scope", "id", "expected", "event", "confirm")
  )
    return { op, scope: target, id, expected, event: input.event, confirm: true };
  if (
    (op === "stop" || op === "pause" || op === "cancel" || op === "resume" || op === "confirm") &&
    identifier(input.task) &&
    only(input, "op", "scope", "id", "expected", "task")
  )
    return { op, id, scope: target, expected, task: input.task };
  if (
    (op === "send" || op === "steer") &&
    typeof text === "string" &&
    Buffer.byteLength(text) <= 32000 &&
    !text.includes("\0") &&
    Buffer.from(text).toString() === text &&
    text.trim()
  ) {
    if (
      op === "send" &&
      only(
        input,
        "op",
        "scope",
        "id",
        "expected",
        "text",
        "dependsOn",
        "recipients",
        "replyTo",
        "revisionOf",
        "independent",
      ) &&
      (input.recipients === undefined ||
        (Array.isArray(input.recipients) &&
          input.recipients.length > 0 &&
          input.recipients.length <= 5 &&
          input.recipients.every(isRole))) &&
      (input.revisionOf === undefined || identifier(input.revisionOf)) &&
      (input.replyTo === undefined || identifier(input.replyTo)) &&
      (input.independent === undefined || typeof input.independent === "boolean") &&
      (input.dependsOn === undefined || identifier(input.dependsOn))
    )
      return {
        op,
        id,
        scope: target,
        expected,
        text,
        ...(input.recipients ? { recipients: [...input.recipients] } : {}),
        ...(input.revisionOf ? { revisionOf: input.revisionOf } : {}),
        ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        ...(input.independent === undefined ? {} : { independent: input.independent }),
        ...(input.dependsOn ? { dependsOn: input.dependsOn } : {}),
      };
    if (
      op === "steer" &&
      only(input, "op", "scope", "id", "expected", "text", "task") &&
      identifier(input.task)
    )
      return { op, id, scope: target, expected, text, task: input.task };
  }
  if (
    op === "post" &&
    only(input, "op", "scope", "id", "expected", "text", "revisionOf") &&
    (input.revisionOf === undefined || identifier(input.revisionOf)) &&
    typeof text === "string" &&
    Buffer.byteLength(text) <= 32768 &&
    !text.includes("\0") &&
    Buffer.from(text).toString() === text &&
    text.trim() !== ""
  )
    return {
      op,
      id,
      expected,
      text,
      scope: target,
      ...(input.revisionOf ? { revisionOf: input.revisionOf } : {}),
    };
  return null;
}
