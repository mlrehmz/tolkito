import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Revision, ScriptView, Section } from "../scripts/types.ts";
import type { Request, Result, Scope } from "../studio/contracts.ts";
import { lookup, state } from "./index.ts";

const reviewTtl = 5 * 60_000;
const reviewLimit = 128;
type ScriptState = { event: string; view: ScriptView };
type Review = {
  source: string;
  target: string;
  project: string;
  sourceHead: number;
  targetHead: number;
  sourceRevision: number;
  targetRevision: number;
  content: string;
  expires: number;
};
const reviews = new Map<string, Review>();
const sections: readonly Section[] = ["hook", "body", "ending"];

function readScript(
  raw: string | undefined,
): { raw: string; saved: ScriptState; head: Revision } | undefined {
  if (!raw) return;
  try {
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || !("event" in saved) || !("view" in saved)) return;
    const value = saved as ScriptState;
    const history = value.view?.history;
    const head = history?.at(-1);
    if (
      typeof value.event !== "string" ||
      !Array.isArray(history) ||
      !head ||
      !Number.isSafeInteger(head.id) ||
      head.id <= 0 ||
      !head.lines ||
      !sections.every((section) => typeof head.lines[section] === "string")
    )
      return;
    return { raw, saved: value, head };
  } catch {
    return;
  }
}

function fingerprint(source: string, target: string): string {
  return createHash("sha256").update(source).update("\0").update(target).digest("hex");
}

function expire(now: number) {
  for (const [token, review] of reviews) if (review.expires <= now) reviews.delete(token);
}

function makeRoom() {
  while (reviews.size >= reviewLimit) {
    const first = reviews.keys().next().value;
    if (first === undefined) break;
    reviews.delete(first);
  }
}

function sameScope(left: Scope, right: Scope): boolean {
  return (
    left.project === right.project &&
    left.timeline === right.timeline &&
    left.room === right.room &&
    left.thread === right.thread
  );
}

function validScope(db: DatabaseSync, scope: Scope, source: string) {
  const targetBranch = lookup(db, scope.timeline);
  const sourceBranch = lookup(db, source);
  if (
    !targetBranch ||
    !sourceBranch ||
    targetBranch.scope.project !== scope.project ||
    !sameScope(targetBranch.scope, scope) ||
    sourceBranch.scope.project !== scope.project ||
    source === scope.timeline
  )
    return;
  return { targetBranch, sourceBranch };
}

/** Return a scoped comparison and a short-lived token bound to both exact revisions. */
export function compare(db: DatabaseSync, scope: Scope, source: string): Result {
  const branches = validScope(db, scope, source);
  if (!branches) return { kind: "error", code: "denied" };
  const sourceState = readScript(state(db, source, "script"));
  const targetState = readScript(state(db, scope.timeline, "script"));
  if (!sourceState || !targetState) return { kind: "error", code: "conflict" };

  const now = Date.now();
  expire(now);
  makeRoom();
  const review = randomUUID();
  const content = fingerprint(sourceState.raw, targetState.raw);
  reviews.set(review, {
    source,
    target: scope.timeline,
    project: scope.project,
    sourceHead: branches.sourceBranch.cursor,
    targetHead: branches.targetBranch.cursor,
    sourceRevision: sourceState.head.id,
    targetRevision: targetState.head.id,
    content,
    expires: now + reviewTtl,
  });

  return {
    kind: "comparisonView",
    sourceOrigins: sectionOrigins(sourceState.saved.view, sourceState.head),
    targetOrigins: sectionOrigins(targetState.saved.view, targetState.head),
    source: sourceState.head,
    target: targetState.head,
    sourceHead: branches.sourceBranch.cursor,
    targetHead: branches.targetBranch.cursor,
    review,
  };
}

function sectionOrigins(view: ScriptView, head: Revision) {
  return {
    hook: sectionOrigin(view, head, "hook"),
    body: sectionOrigin(view, head, "body"),
    ending: sectionOrigin(view, head, "ending"),
  };
}

function sectionOrigin(view: ScriptView, head: Revision, section: Section) {
  const revisions = new Map(view.history.map((revision) => [revision.id, revision]));
  let current: Revision | undefined = head;
  while (current) {
    const merged = current.merge?.sections[section];
    if (merged) return { author: merged.author, revision: merged.revision };
    if (current.section === section || current.restored !== undefined || current.parent === 0)
      return { author: current.author, revision: current.id };
    current = revisions.get(current.parent);
  }
  return { author: head.author, revision: head.id };
}

/**
 * Accept selected source sections after rechecking the review token, branch access,
 * both event heads and the exact serialized script contents. The caller owns the
 * surrounding transaction and writes the merge event and command receipt.
 */
export function merge(
  db: DatabaseSync,
  scope: Scope,
  request: Extract<Request, { op: "merge" }>,
  event: string,
): boolean {
  const now = Date.now();
  expire(now);
  const review = reviews.get(request.review);
  if (!review) return false;
  reviews.delete(request.review);

  if (
    request.confirm !== true ||
    !request.reason.trim() ||
    request.sections.length === 0 ||
    request.sections.length > sections.length ||
    new Set(request.sections).size !== request.sections.length ||
    !request.sections.every((section) => sections.includes(section)) ||
    !sameScope(request.scope, scope)
  )
    return false;

  const branches = validScope(db, scope, review.source);
  if (
    !branches ||
    review.target !== scope.timeline ||
    review.project !== scope.project ||
    branches.sourceBranch.cursor !== review.sourceHead ||
    branches.targetBranch.cursor !== review.targetHead
  )
    return false;

  const sourceState = readScript(state(db, review.source, "script"));
  const targetState = readScript(state(db, scope.timeline, "script"));
  if (
    !sourceState ||
    !targetState ||
    fingerprint(sourceState.raw, targetState.raw) !== review.content ||
    sourceState.head.id !== review.sourceRevision ||
    targetState.head.id !== review.targetRevision
  )
    return false;

  const nextId = targetState.head.id + 1;
  if (!Number.isSafeInteger(nextId)) return false;
  const selected = new Set(request.sections);
  const lines = { ...targetState.head.lines };
  const attribution: Partial<Record<Section, { author: string; revision: number }>> = {};
  for (const section of selected) {
    lines[section] = sourceState.head.lines[section];
    attribution[section] = sectionOrigin(sourceState.saved.view, sourceState.head, section);
  }

  const revision: Revision = {
    id: nextId,
    parent: targetState.head.id,
    lines,
    author: "creator",
    reason: request.reason,
    source: event,
    merge: {
      timeline: review.source,
      revision: sourceState.head.id,
      sections: attribution,
    },
  };
  const view: ScriptView = {
    ...targetState.saved.view,
    history: [...targetState.saved.view.history, revision],
  };
  const value = JSON.stringify({ event, view });
  if (Buffer.byteLength(value) > 240_000) return false;
  db.prepare("INSERT OR REPLACE INTO metadata VALUES('script',?)").run(value);
  return true;
}
