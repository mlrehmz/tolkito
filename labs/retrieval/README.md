# E4 retrieval

## Responsibility

02.1–02.2 disposable comparison of scoped recent history, FTS5, causal links and sourced summaries. No product store, model, hosted service or external package.

## Interface

`RetrievalStudy(records).query(method, query)` accepts project, branch, section, anchor, text and an integer estimated evidence-token allowance. It returns eligible originals or current sourced summaries, estimated evidence tokens, and explicit overflow with missing mandatory IDs. Close the study after use.

All candidates share project/branch/section filtering, current corrections and mandatory-first packing. A newer correction supersedes an identified older record only in the exact same section. Section `*` is project-wide within the selected branch. No implicit branch ancestry is inferred.

- `recent`: newest scoped original messages after mandatory context.
- `fts`: real SQLite FTS5 `unicode61`, up to 12 literal query terms and 32 matches. Rebuild the search corpus from eligible current originals before ranking, including scope-local BM25 statistics. Query latency includes this disposable index preparation.
- `causal`: recursive SQL through explicit links, at most depth 8 and 128 visits, with path cycle detection and deduplication. Prefer nearest links, then older original evidence; omit the query anchor itself. Scope applies to every hop. Superseded records can connect the graph but never become returned evidence.
- `summaries`: newest summaries whose non-summary sources all remain current and authorized. Prewritten fixture summaries test provenance/invalidation, not automatic summarization quality.

The common evidence allowance is 45 in comparison cases. `ceil((ID length + text length + 8) / 4)` is an uncalibrated character heuristic; multilingual token accuracy is unknown. Task-envelope size is charged equally outside the evidence allowance. Reports also measure serialized prompt characters/bytes and estimate full prompt tokens. No provider is invoked.

## Dependencies

Node 22 built-in SQLite/FTS5 and static F2 records. SQLite databases exist only in memory. Shared scope/correction/budget safety is intentionally independent of the candidate ranking.

## State and privacy

Synthetic data only. Constructing a new study resets its database. Raw local timings and evidence snapshots belong outside the checkout; do not package or publish them.

## Verification

`npm run test:layer -- 02` runs all discovery tests. Select one retrieval case group with `npm run test:layer -- 02 02.1` or `02.2`. Strict types: `npm run check`; cumulative suite: `npm test`.

Run measurements with `node --experimental-strip-types labs/retrieval/run.ts`. The runner uses 20 repetitions per candidate/case, rotates first-candidate order, retains every query sample and records initialization separately. Six labeled cases produce 480 observations. Report fields include mandatory misses, unauthorized hits, useful information-unit recall, irrelevant estimated tokens, estimated/serialized prompt size and measured query latency. Process RSS is a coarse whole-run observation, not per-candidate memory attribution.

The least complex automatic candidate retaining all sampled useful information is provisionally bounded causal traversal. Recent history passes mandatory/scope safety but loses optional continuity; FTS misses Arabic/Darija affixes and a synonym case; hand-written summaries perform well but their generation and upkeep remain unvalidated. Labels await human review; no production adoption or general quality claim follows.

## Change impact

Recheck context compiler, typed correction/causal links and F2 relevance labels before any production port. Production branch ancestry, ingestion, incremental indexing, summary generation, full context reservation and UI inspection remain later-layer responsibilities.
