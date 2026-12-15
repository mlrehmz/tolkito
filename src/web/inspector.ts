import type { FeedEvent } from "../studio/contracts.js";
export function inspector() {
  const attempts = new Map<string, { body: HTMLElement; start: FeedEvent }>();
  const sources = new Map<string, string>();
  const partial = new Map<string, string>();
  function observe(event: FeedEvent, row?: HTMLElement) {
    if (event.text !== undefined && event.type !== "message") sources.set(event.event, event.text);
    if (!event.attempt || !row) return;
    if (event.type === "batch" && event.text) {
      const accumulated = (partial.get(event.attempt) ?? "") + event.text;
      if (accumulated.length <= 32000) partial.set(event.attempt, accumulated);
    }
    if (event.type === "completed") {
      const text = partial.get(event.attempt);
      if (text) sources.set(event.event, text);
    }
    if (["completed", "cancelled", "uncertain", "interrupted", "stale"].includes(event.type))
      partial.delete(event.attempt);
    if (event.generation) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Inspect generation";
      const body = document.createElement("pre");
      details.append(summary, body);
      row.querySelector(".message")?.append(details);
      attempts.set(event.attempt, { body, start: event });
    }
    const item = attempts.get(event.attempt);
    if (!item || event.type === "batch" || event.type === "resumed") return;
    const { start, body } = item;
    const g = start.generation;
    if (!g) return;
    const unavailable = "Unavailable";
    body.textContent = [
      `Trigger · ${g.trigger ?? unavailable}`,
      g.rationale ?? "Rationale unavailable",
      `Model · ${g.model} · ${g.maxTokens} max tokens · sampling defaults unavailable`,
      `Identity · ${g.pin?.id ?? g.owner} · behavior v${g.behavior} · skills v${g.skills}`,
      `Attempt · ${start.attempt}`,
      `Started · ${start.at ? new Date(start.at).toISOString() : unavailable}`,
      `Elapsed · ${event !== start && event.at && start.at ? `${event.at - start.at} ms` : unavailable}`,
      `Total tokens · ${event.tokens ?? unavailable}`,
      "System instruction",
      g.brief,
      g.independent ? "Independent proposal · prior outputs excluded" : "Permitted sources",
      ...(g.sources ?? [g.input]).map((id) => `${id}\n${sources.get(id) ?? unavailable}`),
      ...(g.evidence
        ? [
            `Context size · ${g.evidence.tokens} UTF-8 bytes (conservative token budget)`,
            "Selected evidence · exact revisions",
            ...g.evidence.used.map((source) =>
              [
                `${source.id}@${source.revision} · ${source.kind} · ${source.section}`,
                `Scope · ${source.scope} · cursor ${source.cursor}`,
                `Selection · ${g.evidence?.reasons?.[source.id] ?? "Selected by context compiler"}`,
                `Dependencies · ${JSON.stringify(source.dependencies)}`,
                source.text,
                source.uncertainty ? `Uncertainty · ${source.uncertainty}` : "",
                source.counterexample ? `Counterexample · ${source.counterexample}` : "",
                source.localOnly ? "Local only · external transfer prohibited" : "",
                source.kind === "reference" ? "External claims require verification" : "",
              ]
                .filter(Boolean)
                .join("\n"),
            ),
            "Omitted evidence",
            ...g.evidence.omitted.map((source) => `${source.id} · ${source.reason}`),
          ]
        : ["Context evidence unavailable"]),
    ].join("\n");
  }
  return {
    observe,
    reset() {
      sources.clear();
      partial.clear();
      attempts.clear();
    },
  };
}
