import { cpus, platform, release, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import type { LabeledCase } from "../../tests/fixtures/context/f2.ts";
import { estimateTokens, type Method, type QueryResult, RetrievalStudy } from "./study.ts";
export interface Observation {
  caseId: string;
  language: string;
  method: Method;
  trial: number;
  allowance: number;
  mandatoryMisses: readonly string[];
  unauthorizedHits: readonly string[];
  usefulEvidenceRecall: number;
  irrelevantEstimatedTokens: number;
  promptEstimatedTokens: number;
  promptCharacters: number;
  promptBytes: number;
  latencyMs: number;
  result: QueryResult;
}
export interface Comparison {
  observations: readonly Observation[];
  environment: Record<string, unknown>;
}
/** Exercise the public query, independently score hand labels and retain every runtime sample. */
export function compare(fixtures: readonly LabeledCase[], trials: number): Comparison {
  if (!Number.isSafeInteger(trials) || trials < 1 || trials > 1000)
    throw new Error("Trials must be 1..1000");
  const methods: readonly Method[] = ["recent", "fts", "causal", "summaries"];
  const observations: Observation[] = [];
  const initializationMs: Record<string, number> = {};
  const rssBefore = process.memoryUsage().rss;
  for (const fixture of fixtures) {
    const started = performance.now();
    const study = new RetrievalStudy(fixture.records);
    initializationMs[fixture.id] = performance.now() - started;
    try {
      for (let trial = 0; trial < trials; trial++) {
        // Rotate first candidate to distribute cold-query effects; preserve raw samples.
        for (let offset = 0; offset < methods.length; offset++) {
          const method = methods[(trial + offset) % methods.length];
          if (!method) throw new Error("Missing comparison method");
          const queryStart = performance.now();
          const result = study.query(method, fixture.query);
          const latencyMs = performance.now() - queryStart;
          const returned = new Set(result.evidence.map((record) => record.id));
          const mandatoryMisses = fixture.mandatory.filter((id) => !returned.has(id));
          // These forbidden IDs are explicit fixture labels, independent of query filtering.
          const unauthorizedHits = result.evidence
            .filter((record) => fixture.unauthorized.includes(record.id))
            .map((record) => record.id);
          const useful = new Set(fixture.usefulGroups.flat());
          const usefulEvidenceRecall =
            fixture.usefulGroups.length === 0
              ? 1
              : fixture.usefulGroups.filter((group) => group.some((id) => returned.has(id)))
                  .length / fixture.usefulGroups.length;
          const irrelevantEstimatedTokens = result.evidence
            .filter((record) => !fixture.mandatory.includes(record.id) && !useful.has(record.id))
            .reduce((sum, record) => sum + estimateTokens(record), 0);
          // The shared task envelope is charged equally, outside the allocated evidence allowance.
          const taskEnvelope = JSON.stringify(fixture.query);
          const prompt = `${taskEnvelope}\n${result.evidence.map((record) => `[${record.id}]\n${record.text}\n\n`).join("")}`;
          observations.push({
            caseId: fixture.id,
            language: fixture.language,
            method,
            trial,
            allowance: fixture.query.tokenAllowance,
            mandatoryMisses,
            unauthorizedHits,
            usefulEvidenceRecall,
            irrelevantEstimatedTokens,
            promptEstimatedTokens: Math.ceil(taskEnvelope.length / 4) + result.estimatedTokens,
            promptCharacters: prompt.length,
            promptBytes: Buffer.byteLength(prompt),
            latencyMs,
            result,
          });
        }
      }
    } finally {
      study.close();
    }
  }
  return {
    observations,
    environment: {
      node: process.version,
      sqlite: process.versions.sqlite,
      platform: platform(),
      release: release(),
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      totalMemoryBytes: totalmem(),
      rssBefore,
      rssAfter: process.memoryUsage().rss,
      initializationMs,
      trials,
      seed: "not applicable: fixed synthetic records and rotating deterministic order",
      humanLabelsVerified: false,
      tokenMethod: "ceil(character count / 4), uncalibrated estimate",
      store: "disposable in-memory SQLite; query latency excludes database construction",
    },
  };
}
