import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Provider } from "./index.ts";

export type Approval = (preview: string, signal: AbortSignal) => Promise<boolean>;

// Isolated free-only trial. Each request consumes a slot even after cancellation.
// Unconfirmed outcomes block further dispatch. Never reuse trial directories.
export function supervised(
  dir: string,
  transport: Provider,
  approve: Approval,
  limit: number,
): Provider {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10)
    throw Error("Choose one to ten trial requests");
  return {
    model: transport.model,
    supervised: true,
    async *stream(input) {
      const { brief, text, attempt, signal } = input;
      signal.throwIfAborted();
      const max = Buffer.byteLength(brief) + Buffer.byteLength(text) + 1024;
      if (max > 8000) throw Error("Shorten the trial prompt");
      const preview = JSON.stringify({
        model: transport.model,
        brief,
        text,
        maxOutput: 512,
      }).replace(
        /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
        (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
      );
      const db = new DatabaseSync(join(dir, "trial.sqlite"));
      try {
        db.exec(
          "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, ceiling INTEGER NOT NULL, tokens INTEGER)",
        );
        const available = db
          .prepare(
            "SELECT 1 WHERE (SELECT count(*) FROM requests) < ? AND NOT EXISTS (SELECT 1 FROM requests WHERE tokens IS NULL OR id=?)",
          )
          .get(limit, attempt);
        if (!available) throw Error("Trial exhausted or a previous request has unknown usage");
        if (!(await approve(preview, signal))) throw Error("Transfer declined");
        signal.throwIfAborted();
        const change = db
          .prepare(
            "INSERT INTO requests SELECT ?,?,NULL WHERE (SELECT count(*) FROM requests) < ? AND NOT EXISTS (SELECT 1 FROM requests WHERE tokens IS NULL)",
          )
          .run(attempt, max, limit);
        if (!change.changes) throw Error("Trial exhausted or a previous request has unknown usage");
        let visible = false;
        for await (const part of transport.stream({ brief, text, attempt, signal })) {
          if (part.type === "delta" && part.text.trim()) visible = true;
          if (part.type === "done") {
            if (!Number.isSafeInteger(part.tokens) || part.tokens < 1 || part.tokens > max)
              throw Error("Check provider usage");
            db.prepare("UPDATE requests SET tokens=? WHERE id=?").run(part.tokens, attempt);
            if (!visible) throw Error("No visible reply. Check usage and shorten the prompt");
          }
          yield part;
        }
      } finally {
        db.close();
      }
    },
  };
}
