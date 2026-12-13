import assert from "node:assert/strict";
import test from "node:test";
import { pin } from "../../src/agents/index.ts";
import type { Candidate } from "../../src/evolution/types.ts";
import { compare } from "../../src/execution/experiment.ts";
import type { Provider } from "../../src/inference/index.ts";

async function run(...arguments_: Parameters<typeof compare>) {
  const result = await compare(...arguments_);
  return {
    ...result,
    pairs: result.pairs.map(({ elapsedMs, ...pair }) => {
      assert.ok(typeof elapsedMs === "number" && Number.isFinite(elapsedMs) && elapsedMs >= 0);
      return pair;
    }),
  };
}

function candidate(): Candidate {
  const baseline = pin("Writer", {
    project: "synthetic",
    timeline: "main",
    room: "room",
    thread: "thread",
  });
  baseline.brief = "Use the permitted baseline instruction.";
  const variant = structuredClone(baseline);
  variant.brief = "Use the permitted changed instruction.";
  return {
    id: "candidate-private-marker",
    baseline,
    variant,
    proposal: {
      kind: "propose",
      role: "Writer",
      base: 1,
      author: "creator",
      evidence: ["private-evidence-marker"],
      hypothesis: "private-hypothesis-marker",
      counterexample: "private-answer-marker",
      risk: "private-risk-marker",
      field: "instruction",
      before: baseline.brief,
      after: variant.brief,
      budget: 4096,
      plan: {
        target: "opening",
        protected: "coherence",
        constraints: "question",
        decision: "creator",
        model: "scripted",
        inputs: ["assigned-input-marker"],
        limit: 2,
      },
    },
    warnings: [],
    cost: 100,
  };
}

test("09.4 isolated runner sends identical assigned input and only each arm's brief", async () => {
  const subject = candidate();
  const before = structuredClone(subject);
  const requests: Parameters<Provider["stream"]>[0][] = [];
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream(request) {
      requests.push(request);
      yield {
        type: "delta",
        text: requests.length === 1 ? "baseline-output-marker" : "variant-output-marker",
        sequence: 1,
      };
      yield { type: "done", tokens: 5 };
    },
  };
  const result = await run(subject, provider, new AbortController().signal);
  assert.deepEqual(result, {
    pairs: [
      {
        input: "assigned-input-marker",
        baseline: "baseline-output-marker",
        variant: "variant-output-marker",
        tokens: [5, 5],
      },
    ],
    attempts: 2,
  });
  assert.deepEqual(
    requests.map(({ brief, text }) => ({ brief, text })),
    [
      { brief: subject.baseline.brief, text: "assigned-input-marker" },
      { brief: subject.variant.brief, text: "assigned-input-marker" },
    ],
  );
  assert.notEqual(requests[0]?.attempt, requests[1]?.attempt);
  for (const request of requests) {
    assert.match(request.attempt, /^[A-Za-z0-9_-]{1,128}$/);
    assert.doesNotMatch(
      JSON.stringify({ brief: request.brief, text: request.text, attempt: request.attempt }),
      /private-|output-marker/,
    );
  }
  assert.deepEqual(subject, before);
});

test("09.4 isolated runner refuses providers without explicit local configuration", async () => {
  let dispatched = 0;
  for (const local of [undefined, false]) {
    const provider: Provider = {
      model: "scripted",
      ...(local === undefined ? {} : { local }),
      async *stream() {
        dispatched++;
        yield { type: "done", tokens: 0 };
      },
    };
    assert.deepEqual(await run(candidate(), provider, new AbortController().signal), {
      pairs: [],
      attempts: 0,
      reason: "Explicit local provider required",
    });
  }
  assert.equal(dispatched, 0);
});

test("09.4 isolated runner blocks unequal model configurations before dispatch", async () => {
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "different-model",
    async *stream() {
      dispatched++;
      yield { type: "done", tokens: 0 };
    },
  };
  assert.deepEqual(await run(candidate(), provider, new AbortController().signal), {
    pairs: [],
    attempts: 0,
    reason: "Model configuration mismatch",
  });
  assert.equal(dispatched, 0);
});

test("09.5 interrupted variant preserves partial provenance and never retries", async () => {
  const controller = new AbortController();
  const subject = candidate();
  subject.proposal.plan.inputs.push("future-private-marker");
  subject.proposal.plan.limit = 4;
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream() {
      dispatched++;
      yield {
        type: "delta",
        sequence: 1,
        text: dispatched === 1 ? "baseline-complete" : "variant-partial",
      };
      if (dispatched === 2) {
        controller.abort();
        yield { type: "delta", sequence: 2, text: "late-text" };
      }
      yield { type: "done", tokens: 7 };
    },
  };
  assert.deepEqual(await run(subject, provider, controller.signal), {
    pairs: [
      {
        input: "assigned-input-marker",
        baseline: "baseline-complete",
        variant: "variant-partial",
        tokens: [7, 0],
        error: "Comparison interrupted",
      },
    ],
    attempts: 2,
    reason: "Comparison interrupted",
  });
  assert.equal(dispatched, 2);
});

test("09.5 failed provider retains the original partial arm without publishing error contents", async () => {
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream() {
      dispatched++;
      yield { type: "delta", sequence: 1, text: "baseline-partial" };
      throw new Error("private-provider-secret");
    },
  };
  assert.deepEqual(await run(candidate(), provider, new AbortController().signal), {
    pairs: [
      {
        input: "assigned-input-marker",
        baseline: "baseline-partial",
        variant: "",
        tokens: [0, 0],
        error: "Provider outcome unknown",
      },
    ],
    attempts: 1,
    reason: "Provider outcome unknown",
  });
  assert.equal(dispatched, 1);
});

test("09.5 mid-stream model drift invalidates evidence and prevents the rival arm", async () => {
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream() {
      dispatched++;
      yield { type: "delta", sequence: 1, text: "baseline-before-drift" };
      provider.model = "changed";
      yield { type: "done", tokens: 3 };
    },
  };
  assert.deepEqual(await run(candidate(), provider, new AbortController().signal), {
    pairs: [
      {
        input: "assigned-input-marker",
        baseline: "baseline-before-drift",
        variant: "",
        tokens: [0, 0],
        error: "Comparison configuration changed",
      },
    ],
    attempts: 1,
    reason: "Comparison configuration changed",
  });
  assert.equal(dispatched, 1);
});

test("09.5 runner reserves both arms and stops at the generation allowance", async () => {
  const subject = candidate();
  subject.proposal.plan.inputs.push("future-private-marker");
  subject.proposal.plan.limit = 3;
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream() {
      dispatched++;
      yield { type: "done", tokens: 1 };
    },
  };
  assert.deepEqual(await run(subject, provider, new AbortController().signal), {
    pairs: [{ input: "assigned-input-marker", baseline: "", variant: "", tokens: [1, 1] }],
    attempts: 2,
    reason: "Generation allowance exhausted",
  });
  assert.equal(dispatched, 2);
});

test("09.5 missing terminal usage preserves partial text as unusable evidence", async () => {
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream() {
      dispatched++;
      yield { type: "delta", sequence: 1, text: "incomplete" };
    },
  };
  assert.deepEqual(await run(candidate(), provider, new AbortController().signal), {
    pairs: [
      {
        input: "assigned-input-marker",
        baseline: "incomplete",
        variant: "",
        tokens: [0, 0],
        error: "Provider stream incomplete",
      },
    ],
    attempts: 1,
    reason: "Provider stream incomplete",
  });
  assert.equal(dispatched, 1);
});

test("09.5 malformed or out-of-order events cannot create a complete pair", async () => {
  const invalid = [
    { type: "delta", sequence: 3, text: "gap" },
    { type: "delta", sequence: 1, text: "duplicate" },
    { type: "delta", sequence: 2, text: "\0" },
    { type: "done", tokens: -1 },
    { type: "done", tokens: 1.5 },
    { type: "unknown" },
    null,
  ];
  for (const part of invalid) {
    let dispatched = 0;
    const provider: Provider = {
      local: true,
      model: "scripted",
      async *stream() {
        dispatched++;
        yield { type: "delta", sequence: 1, text: "retained" };
        yield part as { type: "done"; tokens: number };
        yield { type: "done", tokens: 2 };
      },
    };
    const result = await run(candidate(), provider, new AbortController().signal);
    assert.deepEqual(result, {
      pairs: [
        {
          input: "assigned-input-marker",
          baseline: "retained",
          variant: "",
          tokens: [0, 0],
          error: "Invalid provider event",
        },
      ],
      attempts: 1,
      reason: "Invalid provider event",
    });
    assert.equal(dispatched, 1);
  }
});

test("09.5 output allowance stops an arm while retaining its permitted partial draft", async () => {
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream() {
      dispatched++;
      yield { type: "delta", sequence: 1, text: "retained" };
      yield { type: "delta", sequence: 2, text: "x".repeat(32768) };
      yield { type: "done", tokens: 8 };
    },
  };
  assert.deepEqual(await run(candidate(), provider, new AbortController().signal), {
    pairs: [
      {
        input: "assigned-input-marker",
        baseline: "retained",
        variant: "",
        tokens: [0, 0],
        error: "Output allowance exhausted",
      },
    ],
    attempts: 1,
    reason: "Output allowance exhausted",
  });
  assert.equal(dispatched, 1);
});

test("09.5 oversized requests are blocked before either arm is dispatched", async () => {
  const subject = candidate();
  subject.proposal.plan.inputs[0] = "x".repeat(32768);
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream() {
      dispatched++;
      yield { type: "done", tokens: 1 };
    },
  };
  assert.deepEqual(await run(subject, provider, new AbortController().signal), {
    pairs: [],
    attempts: 0,
    reason: "Input allowance exhausted",
  });
  assert.equal(dispatched, 0);
});

test("09.5 modified candidate inputs cannot inherit a running comparison", async () => {
  const subject = candidate();
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream() {
      dispatched++;
      yield { type: "delta", sequence: 1, text: "before-change" };
      subject.variant.brief = "unreviewed-change";
      yield { type: "done", tokens: 1 };
    },
  };
  assert.deepEqual(await run(subject, provider, new AbortController().signal), {
    pairs: [
      {
        input: "assigned-input-marker",
        baseline: "before-change",
        variant: "",
        tokens: [0, 0],
        error: "Comparison configuration changed",
      },
    ],
    attempts: 1,
    reason: "Comparison configuration changed",
  });
  assert.equal(dispatched, 1);
});

test("09.5 per-arm deadline preserves partial text and requests cancellation", async (context) => {
  const deadline = new AbortController();
  context.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    assert.equal(milliseconds, 300000);
    return deadline.signal;
  });
  let dispatched = 0;
  const provider: Provider = {
    local: true,
    model: "scripted",
    async *stream(request) {
      dispatched++;
      yield { type: "delta", sequence: 1, text: "before-deadline" };
      deadline.abort();
      assert.equal(request.signal.aborted, true);
      yield { type: "delta", sequence: 2, text: "after-deadline" };
    },
  };
  assert.deepEqual(await run(candidate(), provider, new AbortController().signal), {
    pairs: [
      {
        input: "assigned-input-marker",
        baseline: "before-deadline",
        variant: "",
        tokens: [0, 0],
        error: "Generation deadline reached",
      },
    ],
    attempts: 1,
    reason: "Generation deadline reached",
  });
  assert.equal(dispatched, 1);
});
