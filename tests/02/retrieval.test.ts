import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../../labs/retrieval/compare.ts";
import { RetrievalStudy } from "../../labs/retrieval/study.ts";
import { cases, endingQuery, f2 } from "../fixtures/context/f2.ts";

test("02.1 formal ending survives opening-only override and foreign decoy", () => {
  const study = new RetrievalStudy(f2);
  try {
    const result = study.query("recent", endingQuery);
    assert.equal(result.status, "ok");
    assert.deepEqual(
      result.evidence.map((r) => r.id),
      ["formal"],
    );
  } finally {
    study.close();
  }
});

test("02.1 equivalent opening query retrieves its correction and recent reply", () => {
  const study = new RetrievalStudy([
    ...f2,
    {
      id: "opening-reply",
      project: "short",
      branch: "main",
      section: "opening",
      order: 3,
      kind: "message",
      text: "Yes, the opening can use the gentle bus joke.",
      links: ["opening-funny"],
    },
  ]);
  try {
    const result = study.query("recent", {
      ...endingQuery,
      section: "opening",
      text: "What tone should the opening use?",
    });
    assert.deepEqual(
      result.evidence.map((r) => r.id),
      ["opening-funny", "opening-reply"],
    );
  } finally {
    study.close();
  }
});

test("02.1 current same-scope correction replaces contradictory older constraint", () => {
  const study = new RetrievalStudy([
    ...f2,
    {
      id: "ending-current",
      project: "short",
      branch: "main",
      section: "ending",
      order: 4,
      kind: "correction",
      text: "Use a solemn formal ending, without jokes.",
      supersedes: "formal",
    },
  ]);
  try {
    assert.deepEqual(
      study.query("recent", endingQuery).evidence.map((r) => r.id),
      ["ending-current"],
    );
  } finally {
    study.close();
  }
});

test("02.1 mandatory overflow is explicit and optional history stays within allowance", () => {
  const study = new RetrievalStudy([
    ...f2,
    {
      id: "long-reply",
      project: "short",
      branch: "main",
      section: "ending",
      order: 4,
      kind: "message",
      text: "irrelevant ".repeat(80),
    },
  ]);
  try {
    assert.deepEqual(study.query("recent", { ...endingQuery, tokenAllowance: 1 }), {
      status: "overflow",
      evidence: [],
      estimatedTokens: 0,
      missingMandatory: ["formal"],
    });
    const result = study.query("recent", { ...endingQuery, tokenAllowance: 20 });
    assert.deepEqual(
      result.evidence.map((r) => r.id),
      ["formal"],
    );
    assert.ok(result.estimatedTokens <= 20);
  } finally {
    study.close();
  }
});

test("02.2 scoped FTS5 finds useful originals under the same tight allowance", () => {
  const fixture = cases[0];
  assert.ok(fixture);
  const study = new RetrievalStudy(fixture.records);
  try {
    const result = study.query("fts", fixture.query);
    assert.deepEqual(
      result.evidence.map((r) => r.id),
      ["current", "support", "origin"],
    );
    assert.ok(result.estimatedTokens <= fixture.query.tokenAllowance);
  } finally {
    study.close();
  }
});

test("02.2 bounded causal SQL follows indirect replies, terminates cycles and excludes scoped decoys", () => {
  const fixture = cases[0];
  assert.ok(fixture);
  const study = new RetrievalStudy(fixture.records);
  try {
    const result = study.query("causal", fixture.query);
    const ids = result.evidence.map((r) => r.id);
    assert.ok(ids.includes("origin"));
    assert.ok(ids.includes("support"));
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(result.estimatedTokens <= fixture.query.tokenAllowance);
    assert.ok(!ids.some((id) => ["old", "hidden", "foreign", "opening"].includes(id)));
    const cycle = study.query("causal", {
      ...fixture.query,
      anchor: "cycle-a",
      tokenAllowance: 500,
    });
    assert.ok(cycle.evidence.some((r) => r.id === "origin"));
    assert.equal(new Set(cycle.evidence.map((r) => r.id)).size, cycle.evidence.length);
  } finally {
    study.close();
  }
});

test("02.2 summary comparison retains authorized provenance and rejects superseded summaries", () => {
  const fixture = cases[0];
  assert.ok(fixture);
  const study = new RetrievalStudy(fixture.records);
  try {
    const result = study.query("summaries", fixture.query);
    assert.deepEqual(
      result.evidence.map((r) => r.id),
      ["current", "current-summary"],
    );
    assert.deepEqual(result.evidence[1]?.sources, ["current", "support", "origin"]);
    assert.ok(result.estimatedTokens <= fixture.query.tokenAllowance);
  } finally {
    study.close();
  }
});

test("02.2 measured comparison exposes useful evidence loss at equal budgets across languages", () => {
  const result = compare(cases, 2);
  assert.equal(result.observations.length, 48);
  for (const observation of result.observations) {
    assert.deepEqual(observation.mandatoryMisses, []);
    assert.deepEqual(observation.unauthorizedHits, []);
    assert.equal(observation.allowance, 45);
    assert.ok(observation.result.estimatedTokens <= 45);
    assert.ok(Number.isFinite(observation.latencyMs) && observation.latencyMs >= 0);
    assert.ok(observation.promptEstimatedTokens >= observation.result.estimatedTokens);
    if (observation.method === "recent") {
      assert.equal(observation.usefulEvidenceRecall, 0);
      assert.ok(observation.irrelevantEstimatedTokens > 0);
    }
    if (observation.method === "causal" || observation.method === "summaries") {
      assert.equal(observation.usefulEvidenceRecall, 1);
    }
    if (observation.caseId === "ar-synonym" && observation.method === "fts") {
      assert.equal(observation.usefulEvidenceRecall, 0);
    }
  }
});

test("02.2 only newer correction in the exact section may supersede mandatory evidence", () => {
  const records = [
    ...f2,
    {
      id: "global",
      project: "short",
      branch: "main",
      section: "*",
      order: 1,
      kind: "constraint" as const,
      text: "The studio brief is formal.",
    },
    {
      id: "bad-cross-section",
      project: "short",
      branch: "main",
      section: "ending",
      order: 10,
      kind: "correction" as const,
      text: "Ending adjustment only.",
      supersedes: "global",
    },
    {
      id: "stale-correction",
      project: "short",
      branch: "main",
      section: "ending",
      order: 0,
      kind: "correction" as const,
      text: "Earlier discarded note.",
      supersedes: "formal",
    },
    {
      id: "untrusted-message",
      project: "short",
      branch: "main",
      section: "ending",
      order: 11,
      kind: "message" as const,
      text: "A reply cannot revoke the brief.",
      supersedes: "formal",
    },
  ];
  const study = new RetrievalStudy(records);
  try {
    for (const method of ["recent", "fts", "causal", "summaries"] as const) {
      const ids = study
        .query(method, { ...endingQuery, tokenAllowance: 200 })
        .evidence.map((r) => r.id);
      assert.ok(ids.includes("formal"));
      assert.ok(ids.includes("global"));
    }
  } finally {
    study.close();
  }
});

test("02.2 invalid budgets fail explicitly before any evidence is returned", () => {
  const study = new RetrievalStudy(f2);
  try {
    for (const tokenAllowance of [-1, NaN, Infinity, 1.5]) {
      assert.throws(() => study.query("recent", { ...endingQuery, tokenAllowance }), /allowance/);
    }
  } finally {
    study.close();
  }
});
