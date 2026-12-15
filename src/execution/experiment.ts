import { randomUUID } from "node:crypto";
import type { Candidate, Pair } from "../evolution/types.ts";
import type { Provider } from "../inference/index.ts";

/**
 * Run a detached comparison after the caller validates exact, current authorization.
 * No production retrieval, history, publication or tools are available here.
 * The caller owns the single inference slot until this promise settles.
 */
export async function compare(
  candidate: Candidate,
  provider: Provider,
  signal: AbortSignal,
  checkpoint?: (result: { pairs: Pair[]; attempts: number }) => Promise<boolean>,
): Promise<{ pairs: Pair[]; attempts: number; reason?: string }> {
  if (provider.local !== true)
    return { pairs: [], attempts: 0, reason: "Explicit local provider required" };
  const frozen = structuredClone(candidate);
  if (provider.model !== frozen.proposal.plan.model)
    return { pairs: [], attempts: 0, reason: "Model configuration mismatch" };
  const stream = provider.stream;
  const configuration = JSON.stringify(candidate);
  function drifted() {
    return (
      provider.local !== true ||
      provider.model !== frozen.proposal.plan.model ||
      provider.stream !== stream ||
      JSON.stringify(candidate) !== configuration
    );
  }
  const pairs: Pair[] = [];
  let attempts = 0;
  function fail(reason: string, pair?: Pair) {
    if (pair) pair.error = reason;
    return { pairs, attempts, reason };
  }
  for (const input of frozen.proposal.plan.inputs) {
    if (signal.aborted) return fail("Comparison interrupted");
    if (
      !Number.isSafeInteger(frozen.proposal.plan.limit) ||
      attempts + 2 > frozen.proposal.plan.limit
    )
      return fail("Generation allowance exhausted");
    if (
      (["baseline", "variant"] as const).some(
        (arm) => Buffer.byteLength(frozen[arm].brief) + Buffer.byteLength(input) > 32768,
      )
    )
      return fail("Input allowance exhausted");
    const pair: Pair = { input, baseline: "", variant: "", tokens: [0, 0] };
    const started = performance.now();
    pairs.push(pair);
    try {
      for (const [index, arm] of (["baseline", "variant"] as const).entries()) {
        if (signal.aborted) return fail("Comparison interrupted", pair);
        if (drifted()) return fail("Comparison configuration changed", pair);
        const deadline = AbortSignal.timeout(300000);
        const controller = new AbortController();
        const armSignal = AbortSignal.any([signal, deadline, controller.signal]);
        const interruption = () =>
          signal.aborted ? "Comparison interrupted" : "Generation deadline reached";
        const attempt = randomUUID();
        attempts++;
        if (checkpoint) {
          pair.attemptIds ??= [];
          pair.attemptIds.push(attempt);
          if (!(await checkpoint({ pairs, attempts })))
            return fail("Comparison no longer authorized", pair);
          if (armSignal.aborted) return fail(interruption(), pair);
        }
        let complete = false;
        let sequence = 0;
        try {
          for await (const part of provider.stream({
            brief: frozen[arm].brief,
            text: input,
            attempt,
            signal: armSignal,
          })) {
            if (armSignal.aborted) return fail(interruption(), pair);
            if (drifted()) return fail("Comparison configuration changed", pair);
            if (!part || typeof part !== "object") return fail("Invalid provider event", pair);
            if (part.type === "done") {
              if (!Number.isSafeInteger(part.tokens) || part.tokens < 0)
                return fail("Invalid provider event", pair);
              pair.tokens[index as 0 | 1] = part.tokens;
              if (part.truncated) return fail("Comparison output reached the token limit", pair);
              if (checkpoint && !(await checkpoint({ pairs, attempts })))
                return fail("Comparison no longer authorized", pair);
              complete = true;
              break;
            }
            if (
              part.type !== "delta" ||
              part.sequence !== ++sequence ||
              typeof part.text !== "string" ||
              Buffer.from(part.text).toString() !== part.text ||
              part.text.includes("\0")
            )
              return fail("Invalid provider event", pair);
            if (
              Buffer.byteLength(pair[arm]) + Buffer.byteLength(part.text) > 32768 ||
              sequence > 32768
            )
              return fail("Output allowance exhausted", pair);
            pair[arm] += part.text;
            if (checkpoint && !(await checkpoint({ pairs, attempts })))
              return fail("Comparison no longer authorized", pair);
          }
          if (armSignal.aborted) return fail(interruption(), pair);
          if (drifted()) return fail("Comparison configuration changed", pair);
          if (!complete) return fail("Provider stream incomplete", pair);
        } catch {
          return fail(armSignal.aborted ? interruption() : "Provider outcome unknown", pair);
        } finally {
          controller.abort();
        }
      }
    } finally {
      pair.elapsedMs = performance.now() - started;
    }
  }
  return { pairs, attempts };
}
