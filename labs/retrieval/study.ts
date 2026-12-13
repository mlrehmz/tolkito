import { DatabaseSync } from "node:sqlite";
/** Disposable E4 query contract. All content is synthetic and in-memory. */
export interface Evidence {
  id: string;
  project: string;
  branch: string;
  section: string;
  order: number;
  kind: "message" | "constraint" | "correction" | "summary";
  text: string;
  links?: readonly string[];
  supersedes?: string;
  sources?: readonly string[];
}
export type Method = "recent" | "fts" | "causal" | "summaries";
export interface Query {
  project: string;
  branch: string;
  section: string;
  anchor: string;
  text: string;
  tokenAllowance: number;
}
export interface QueryResult {
  status: "ok" | "overflow";
  evidence: readonly Evidence[];
  estimatedTokens: number;
  missingMandatory: readonly string[];
}
/** Character heuristic, not a model tokenizer. Includes evidence IDs. */
export function estimateTokens(record: Evidence): number {
  return Math.ceil((record.id.length + record.text.length + 8) / 4);
}
export class RetrievalStudy {
  private readonly db = new DatabaseSync(":memory:");
  constructor(records: readonly Evidence[]) {
    this.db.exec(
      "CREATE TABLE evidence (id TEXT PRIMARY KEY, project TEXT, branch TEXT, section TEXT, ordering INTEGER, data TEXT)",
    );
    this.db.exec(
      "CREATE VIRTUAL TABLE search USING fts5(id UNINDEXED, text, tokenize='unicode61')",
    );
    this.db.exec("CREATE TABLE links (source TEXT, target TEXT, PRIMARY KEY (source,target))");
    const link = this.db.prepare("INSERT INTO links VALUES (?, ?)");
    const insert = this.db.prepare("INSERT INTO evidence VALUES (?, ?, ?, ?, ?, ?)");
    try {
      for (const record of records) {
        insert.run(
          record.id,
          record.project,
          record.branch,
          record.section,
          record.order,
          JSON.stringify(record),
        );
        for (const target of new Set(record.links ?? [])) link.run(record.id, target);
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  query(method: Method, query: Query): QueryResult {
    if (!Number.isSafeInteger(query.tokenAllowance) || query.tokenAllowance < 0)
      throw new Error("Token allowance must be a non-negative safe integer");
    if (method !== "recent" && method !== "fts" && method !== "causal" && method !== "summaries")
      throw new Error("Unsupported E4 retrieval method");
    const rows = this.db
      .prepare(
        "SELECT data FROM evidence WHERE project=? AND branch=? AND (section=? OR section='*') ORDER BY ordering DESC, id",
      )
      .all(query.project, query.branch, query.section);
    const eligible = rows.map((row) => JSON.parse(String(row.data)) as Evidence);
    const byId = new Map(eligible.map((r) => [r.id, r]));
    const superseded = new Set(
      eligible.flatMap((record) => {
        const previous = record.supersedes ? byId.get(record.supersedes) : undefined;
        return record.kind === "correction" &&
          previous &&
          record.section === previous.section &&
          record.order > previous.order
          ? [previous.id]
          : [];
      }),
    );
    const current = eligible.filter((r) => !superseded.has(r.id));
    const mandatory = current.filter((r) => r.kind === "constraint" || r.kind === "correction");
    let estimatedTokens = mandatory.reduce((n, r) => n + estimateTokens(r), 0);
    if (estimatedTokens > query.tokenAllowance)
      return {
        status: "overflow",
        evidence: [],
        estimatedTokens: 0,
        missingMandatory: mandatory.map((r) => r.id),
      };
    let optional = current.filter((r) => r.kind === "message");
    if (method === "fts") {
      // Rebuild only the authorized current originals: even BM25 statistics stay scope-local.
      // This disposable synchronous lab charges index preparation to each FTS query latency.
      this.db.exec("DELETE FROM search");
      const index = this.db.prepare("INSERT INTO search VALUES (?, ?)");
      for (const record of optional) index.run(record.id, record.text);
      const terms = query.text.match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) ?? [];
      const matches =
        terms.length === 0
          ? []
          : this.db
              .prepare(
                "SELECT id FROM search WHERE search MATCH ? ORDER BY bm25(search), id LIMIT 32",
              )
              .all(terms.map((term) => `"${term}"`).join(" OR "));
      const allowed = new Map(optional.map((r) => [r.id, r]));
      optional = matches.flatMap((row) => {
        const record = allowed.get(String(row.id));
        return record ? [record] : [];
      });
    }
    if (method === "causal") {
      // Bound recursive work and depth independently; JSON paths safely detect arbitrary ID cycles.
      const traversed = this.db
        .prepare(`WITH RECURSIVE walk(id, depth, path) AS (
        SELECT id, 0, json_array(id) FROM evidence
          WHERE id=? AND project=? AND branch=? AND (section=? OR section='*')
        UNION ALL
        SELECT target.id, walk.depth+1, json_insert(walk.path, '$[#]', target.id)
          FROM walk JOIN links ON links.source=walk.id JOIN evidence target ON target.id=links.target
          WHERE target.project=? AND target.branch=? AND (target.section=? OR target.section='*')
            AND walk.depth < 8 AND NOT EXISTS (SELECT 1 FROM json_each(walk.path) WHERE value=target.id)
          LIMIT 128
      ) SELECT walk.id, min(depth) distance FROM walk JOIN evidence e ON e.id=walk.id GROUP BY walk.id ORDER BY distance, e.ordering, walk.id`)
        .all(
          query.anchor,
          query.project,
          query.branch,
          query.section,
          query.project,
          query.branch,
          query.section,
        );
      const allowed = new Map(optional.map((r) => [r.id, r]));
      optional = traversed.flatMap((row) => {
        const record = allowed.get(String(row.id));
        return record && record.id !== query.anchor ? [record] : [];
      });
    }
    if (method === "summaries") {
      const originals = new Set(current.filter((r) => r.kind !== "summary").map((r) => r.id));
      optional = current.filter(
        (r) =>
          r.kind === "summary" &&
          r.sources &&
          r.sources.length > 0 &&
          r.sources.every((id) => originals.has(id)),
      );
    }
    const evidence = [...mandatory];
    for (const record of optional) {
      const tokens = estimateTokens(record);
      if (estimatedTokens + tokens <= query.tokenAllowance) {
        evidence.push(record);
        estimatedTokens += tokens;
      }
    }
    return { status: "ok", evidence, estimatedTokens, missingMandatory: [] };
  }
  close(): void {
    this.db.close();
  }
}
