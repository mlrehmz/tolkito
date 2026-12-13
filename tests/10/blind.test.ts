import assert from "node:assert/strict";
import test from "node:test";
import { available, blind, type Case, report } from "../../src/evolution/evaluation.ts";

const pair = {
  input: "Only assigned brief",
  baseline: "Original opening",
  variant: "Scene-first opening",
  tokens: [6, 7] as [number, number],
};
test("10.1 both concealed orders project identical permitted fields", () => {
  for (const reverse of [false, true]) {
    const cases: Case[] = [{ id: "opaque", reverse }];
    const view = blind([pair], cases);
    assert.deepEqual(view, [
      {
        id: "opaque",
        input: pair.input,
        a: reverse ? pair.variant : pair.baseline,
        b: reverse ? pair.baseline : pair.variant,
        judged: false,
      },
    ]);
    assert.equal(report([pair], cases), undefined);
  }
});
test("10.2 ties, neither, baseline loss and missing evidence do not collapse into a score", () => {
  const cases: Case[] = ["A", "Tie", "Neither"].map((choice, i) => ({
    id: String(i),
    reverse: i % 2 === 0,
    judgment: {
      choice: choice as "A" | "Tie" | "Neither",
      dimensions: ["A", "B", "Tie", "Neither"],
      note: "",
      hardFailure: false,
    },
  }));
  const result = report([pair, pair, pair], cases);
  assert.ok(result);
  assert.deepEqual([result.wins, result.losses, result.ties, result.neither], [1, 0, 1, 1]);
  assert.equal(available(result), false);
  assert.equal(report([pair, { ...pair, error: "Interrupted" }, pair], cases), undefined);
});
