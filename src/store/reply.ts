import type { DatabaseSync } from "node:sqlite";
import { isRole } from "../agents/index.ts";
import type { Scope } from "../studio/contracts.ts";

/** Only an authored output in this exact thread can be quoted. Freeze the prefix at the selected event. */
export function replySource(db: DatabaseSync, scope: Scope, event: string, independent: boolean) {
  const target = db
    .prepare(`SELECT actor,cursor,json_extract(links,'$.attempt') AS attempt FROM events
 WHERE id=? AND project=? AND timeline=? AND room=? AND thread=? AND type IN ('batch','completed')`)
    .get(event, scope.project, scope.timeline, scope.room, scope.thread);
  if (!target || !isRole(target.actor) || typeof target.attempt !== "string") return null;
  const ids: string[] = [];
  let text = "";
  if (!independent) {
    const rows = db
      .prepare(`SELECT id,payload FROM events WHERE type='batch' AND actor=? AND cursor<=?
 AND project=? AND timeline=? AND room=? AND thread=? AND json_extract(links,'$.attempt')=? ORDER BY cursor`)
      .iterate(
        target.actor,
        Number(target.cursor),
        scope.project,
        scope.timeline,
        scope.room,
        scope.thread,
        target.attempt,
      );
    for (const row of rows) {
      if (typeof row.payload !== "string" || ids.length >= 512) return null;
      text += row.payload;
      if (Buffer.byteLength(text) > 32000) return null;
      ids.push(String(row.id));
    }
  }
  return { author: target.actor, ids, text };
}
export function replyText(text: string, quote?: string, author?: string) {
  return quote
    ? `Quoted output from ${author} (reference only):\n${quote}\n\nCreator direction:\n${text}`
    : text;
}
