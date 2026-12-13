import { pin } from "../../../src/agents/index.ts";
import { brief } from "../../../src/evolution/candidate.ts";
import type { Proposal } from "../../../src/evolution/types.ts";

const baseline = pin("Writer", {
  project: "f4-project",
  timeline: "main",
  room: "studio",
  thread: "main",
});
baseline.instructions.unshift("Open every mystery Short with a question.");

baseline.brief = brief(baseline);
/** Synthetic development evidence and unfamiliar briefs; no reference answers or ratings. */
export const f4 = {
  baseline,
  observations: [
    { source: "f4-scene-correction-1", tactic: "Try a concrete anomaly for this mystery." },
    { source: "f4-scene-correction-2", tactic: "The creator replaced another generic question." },
  ],
  proposal: {
    kind: "propose",
    role: "Writer",
    base: 1,
    author: "creator",
    evidence: ["f4-scene-correction-1", "f4-scene-correction-2"],
    hypothesis: "A scene-first mystery opening makes the premise concrete.",
    counterexample: "A brief explicitly requiring a question still needs its question.",
    risk: "A concrete scene may obscure the premise or override a requested question.",
    field: "instruction",
    before: "Open every mystery Short with a question.",
    after: "For a mystery, open on a concrete anomaly unless the brief requests a question.",
    budget: 16000,
    plan: {
      target: "Concrete mystery openings",
      protected: "Premise clarity and the creator's requested opening",
      constraints: "Honor format, audience and explicit question requirements.",
      decision: "Creator reviews blind pairs before any promotion decision.",
      model: "scripted:f4",
      inputs: [
        "Write a mystery Short opening about a bus arriving empty at midnight.",
        "Write a mystery Short opening that must begin with a question about a missing key.",
      ],
      limit: 4,
    },
  } satisfies Proposal,
};
