import { isAbsolute } from "node:path";
import type { Request, Scope } from "./contracts.ts";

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
export function parseRequest(input: unknown): Request | null {
  if (!record(input)) return null;
  const { op } = input;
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
  if (
    op === "delete" &&
    input.confirm === true &&
    identifier(input.event) &&
    only(input, "op", "scope", "id", "expected", "event", "confirm")
  )
    return { op, scope: target, id, expected, event: input.event, confirm: true };
  if (
    op === "post" &&
    only(input, "op", "scope", "id", "expected", "text") &&
    typeof text === "string" &&
    Buffer.byteLength(text) <= 32768 &&
    !text.includes("\0") &&
    Buffer.from(text).toString() === text &&
    text.trim() !== ""
  )
    return { op, id, expected, text, scope: target };
  return null;
}
