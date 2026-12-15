import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readReference } from "../context/reference.ts";
import type { MemoryAction, MemoryView } from "../context/types.ts";
import { apply, type Studio } from "../direction/index.ts";
import { forgetStudies } from "./evolution.ts";
import { redactScriptSources } from "./scripts.ts";

type State = {
  files?: Record<string, { name: string; hash: string }>;
  cursor: number;
  view: MemoryView;
  revisions: Record<string, number>;
};
export function memoryView(db: DatabaseSync): State {
  const row = db.prepare("SELECT value FROM metadata WHERE key='memory'").get();
  return row
    ? JSON.parse(String(row.value))
    : {
        cursor: 0,
        view: { sources: [], explore: false, optOut: false, followUp: false },
        revisions: {},
      };
}
export function editMemory(db: DatabaseSync, action: MemoryAction, scope: string, cursor: number) {
  const state = memoryView(db);
  const view = state.view;
  if (action.kind === "settings") {
    view.explore = action.explore;
    view.optOut = action.optOut;
    view.followUp = action.followUp && !action.optOut;
  }
  if (action.kind === "remove" && !view.sources.some((s) => s.id === action.id)) return false;
  const invalid = new Set(
    action.kind === "settings"
      ? view.sources.filter((s) => view.optOut && s.kind === "taste").map((s) => s.id)
      : [action.id],
  );
  for (let size = 0; size !== invalid.size; ) {
    size = invalid.size;
    for (const s of view.sources) if (s.links.some((link) => invalid.has(link))) invalid.add(s.id);
  }
  view.sources = view.sources.filter((s) => !invalid.has(s.id));
  state.files ??= {};
  const files = state.files;
  for (const key of invalid) delete files[key];
  if (action.kind === "save") {
    const { id, text, source: kind, section, links } = action;
    const revision = (state.revisions[id] ?? 0) + 1;
    state.revisions[id] = revision;
    if (view.sources.length >= 64 || links.some((link) => !view.sources.some((s) => s.id === link)))
      return false;
    if ((kind === "summary" || kind === "taste") && !links.length) return false;
    if (view.optOut && kind === "taste") return false;
    let content = text;
    if (kind === "reference") {
      try {
        const file = readReference(root(db), text);
        files[id] = { name: text, hash: file.hash };
        content = file.text;
      } catch {
        return false;
      }
    }
    view.sources.push({
      ...(action.uncertainty ? { uncertainty: action.uncertainty } : {}),
      ...(action.counterexample ? { counterexample: action.counterexample } : {}),
      id,
      text: content,
      kind,
      section,
      links,
      scope,
      cursor,
      revision,
      localOnly:
        kind === "reference" || view.sources.some((s) => s.localOnly && links.includes(s.id)),
      disputed: false,
      dependencies: Object.fromEntries(links.map((link) => [link, state.revisions[link] ?? 0])),
    });
  }
  if (Buffer.byteLength(JSON.stringify(view)) > 150000) return false;
  const cleared = invalid.size > 0 && clearDerived(db, [...invalid]);
  state.cursor = cursor;
  db.prepare("INSERT OR REPLACE INTO metadata VALUES('memory',?)").run(JSON.stringify(state));
  return { cleared };
}

// A stage can quote earlier batches, then seed another stage. Invalidate the
// dependent studio suffix conservatively, preserving creator messages and spend.
export function clearDerived(db: DatabaseSync, invalid?: string[]) {
  const first = db
    .prepare(
      `SELECT min(cursor) AS n FROM events WHERE type='running' AND json_type(links,'$.generation.evidence') IS NOT NULL
      AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(links,'$.generation.evidence.used') source
      WHERE json_extract(source.value,'$.id') IN (SELECT value FROM json_each(?))))`,
    )
    .get(invalid ? 1 : null, JSON.stringify(invalid ?? []))?.n;
  if (typeof first !== "number") return false;
  redactScriptSources(db, first);
  forgetStudies(db, first);
  const derived = "(type IN ('batch','running','direction') OR (type='queued' AND actor='system'))";
  // A fork reads a prefix of its ancestors by reference. Store a visibility
  // restriction for that prefix, and physically redact only this branch's rows.
  // A backup image has no active projection and clears all derived copies.
  if (invalid) {
    db.prepare(`INSERT OR IGNORE INTO branchRedactions(cursor,branch)
      SELECT cursor,(SELECT id FROM active) FROM main.events
      WHERE cursor>=? AND timeline<>(SELECT id FROM active)
        AND cursor IN (SELECT cursor FROM events WHERE cursor>=?) AND ${derived}`).run(
      first,
      first,
    );
  }
  const own = invalid ? "AND timeline=(SELECT id FROM active)" : "";
  db.prepare(`UPDATE main.events SET payload=NULL, links=json_remove(links,'$.generation','$.direction')
    WHERE cursor>=? ${own} AND ${derived}`).run(first);
  resetPlan(db);
  return true;
}
export function resetPlan(db: DatabaseSync) {
  const row = db.prepare("SELECT value FROM metadata WHERE key='direction'").get();
  if (row) {
    const studio: Studio = JSON.parse(String(row.value));
    const reset = apply(studio, {
      kind: "brief",
      brief: studio.view.brief,
      limit: studio.view.limit,
    });
    db.prepare("UPDATE metadata SET value=? WHERE key='direction'").run(JSON.stringify(reset));
  }
}
function root(db: DatabaseSync) {
  return join(dirname(String(db.prepare("PRAGMA database_list").get()?.file)), "references");
}
export function checkFiles(db: DatabaseSync, state: State, selected?: readonly string[]) {
  const files = state.files ?? {};
  for (const id of selected ?? Object.keys(files)) {
    const file = files[id];
    if (!file || readReference(root(db), file.name).hash !== file.hash)
      throw Error("Approval expired");
  }
}
