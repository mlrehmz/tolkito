import type { DatabaseSync } from "node:sqlite";
import { revise } from "../scripts/index.ts";
import type { ScriptAction, ScriptView, Section } from "../scripts/types.ts";
import type { Scope } from "../studio/contracts.ts";
import { replySource } from "./reply.ts";

export function scriptState(db: DatabaseSync): { event: string; view: ScriptView } | undefined {
  const row = db.prepare("SELECT value FROM metadata WHERE key='script'").get();
  return row ? JSON.parse(String(row.value)) : undefined;
}
// Accept the current decision or its associated manual resolution only.
function decided(db: DatabaseSync, scope: Scope, decision: string) {
  const current = db
    .prepare(`SELECT id,cursor,json_extract(links,'$.direction.status') AS status FROM events
 WHERE type='direction' AND project=? AND timeline=? AND room=? AND thread=? ORDER BY cursor DESC LIMIT 1`)
    .get(scope.project, scope.timeline, scope.room, scope.thread);
  if (current?.status !== "Decided") return false;
  if (current.id === decision) return true;
  // Reservation snapshots copy the decision but do not replace its authority.
  const settled = db
    .prepare(`SELECT id,cursor FROM events
 WHERE type='direction' AND project=? AND timeline=? AND room=? AND thread=?
 AND json_extract(links,'$.trigger') IS NOT 'reserved' ORDER BY cursor DESC LIMIT 1`)
    .get(scope.project, scope.timeline, scope.room, scope.thread);
  if (!settled) return false;
  if (settled.id === decision) return true;
  const previous = db
    .prepare(
      "SELECT id,type FROM events WHERE cursor<? AND type IN ('direction','resolve') ORDER BY cursor DESC LIMIT 1",
    )
    .get(Number(settled.cursor));
  return previous?.type === "resolve" && previous.id === decision;
}
export function saveScript(
  db: DatabaseSync,
  scope: Scope,
  action: ScriptAction,
  event: string,
): boolean {
  if (action.kind === "create" && !decided(db, scope, action.decision)) return false;
  const view = scriptState(db)?.view ?? { history: [], proposals: [], approved: [] };
  let origin: { author: string; text: string } | undefined;
  if (action.kind === "propose") {
    const turn = db
      .prepare(`SELECT json_extract(r.links,'$.generation.scriptBase') AS base,
 json_type(r.links,'$.generation') AS generation
 FROM events c JOIN events r ON r.type='running' AND r.cursor<c.cursor
 AND json_extract(c.links,'$.attempt')=json_extract(r.links,'$.attempt')
 WHERE c.type='completed' AND c.id=?`)
      .get(action.source);
    if (!turn?.generation || turn.base !== action.base) return false;
    const quote = replySource(db, scope, action.source, false);
    if (!quote || !["Writer", "Editor"].includes(quote.author) || !quote.text.trim()) return false;
    origin = { author: quote.author, text: quote.text };
  }
  const updated = revise(view, action, event, origin);
  if (!updated) return false;
  const value = JSON.stringify({ event, view: updated });
  // Preserve room feed delivery bounds even when the head includes many versions.
  if (Buffer.byteLength(value) > 240000) return false;
  db.prepare("INSERT OR REPLACE INTO metadata VALUES('script',?)").run(value);
  return true;
}

// A removed source cannot survive in a pending proposal, a later copy of an
// accepted section, or a restore. Independent creator edits break that lineage.
export function redactScriptSources(db: DatabaseSync, first: number) {
  const state = scriptState(db);
  if (!state) return;
  const affected = new Set<string>();
  const lookup = db.prepare("SELECT 1 FROM events WHERE id=? AND type='completed' AND cursor>=?");
  for (const p of state.view.proposals) if (lookup.get(p.source, first)) affected.add(p.source);
  if (!affected.size) return;
  state.view.proposals = state.view.proposals.filter((p) => !affected.has(p.source));
  const hidden = new Map<number, Set<Section>>();
  for (const r of state.view.history) {
    const sections = new Set(hidden.get(r.restored ?? r.parent));
    if (r.section) {
      if (affected.has(r.source)) sections.add(r.section);
      else sections.delete(r.section);
    }
    hidden.set(r.id, sections);
    for (const key of sections) r.lines[key] = "";
    if (sections.size) {
      r.reason = "Source removed. Review this revision before use.";
      state.view.approved = state.view.approved.filter((id) => id !== r.id);
    }
  }
  db.prepare("UPDATE metadata SET value=? WHERE key='script'").run(JSON.stringify(state));
}
