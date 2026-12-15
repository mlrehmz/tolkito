import assert from "node:assert/strict";
import test from "node:test";
import { retained, shorts, validatePlan } from "../../src/direction/plan.ts";

test("06.1 Shorts assigns finite stages to their responsible roles", () => {
  assert.deepEqual(
    shorts().map(({ id, owner, needs, tools, limit }) => ({ id, owner, needs, tools, limit })),
    [
      { id: "writer", owner: "Writer", needs: [], tools: [], limit: 1 },
      { id: "critic", owner: "Critic", needs: [], tools: [], limit: 1 },
      { id: "objection", owner: "Critic", needs: ["writer", "critic"], tools: [], limit: 1 },
      { id: "defense", owner: "Writer", needs: ["objection"], tools: [], limit: 1 },
      { id: "revision", owner: "Writer", needs: ["defense"], tools: [], limit: 1 },
      { id: "followup", owner: "Critic", needs: ["revision"], tools: [], limit: 1 },
      { id: "decision", owner: "Director", needs: ["revision", "followup"], tools: [], limit: 1 },
    ],
  );
});

test("06.2 valid proposals return detached dependency-ordered plans", () => {
  assert.deepEqual(validatePlan(shorts().reverse()), shorts());
});

test("06.2 malformed proposals return a reason without throwing", () => {
  assert.deepEqual(
    [null, {}, "plan", [], [null], [...shorts(), shorts()[0]], Array(6)].map(
      (input) => typeof validatePlan(input),
    ),
    ["string", "string", "string", "string", "string", "string", "string"],
  );
});

test("06.2 stage identities and their owners cannot be replaced or duplicated", () => {
  const inputs = [
    [{ id: "obsolete" }],
    [{ id: "critic" }],
    [{ owner: "Director" }],
    [{ owner: "Specialist" }],
  ].map(([patch]) =>
    shorts().map((stage, index) => (index === 0 ? { ...stage, ...patch } : stage)),
  );
  assert.deepEqual(
    inputs.map((input) => typeof validatePlan(input)),
    ["string", "string", "string", "string"],
  );
});

test("06.2 every stage has concrete completion criteria and one tool-free execution", () => {
  const patches = [
    { deliverable: " " },
    { criteria: "" },
    { criteria: 1 },
    { limit: 2 },
    { limit: null },
    { tools: ["shell"] },
    { tools: null },
    { retries: 2 },
  ];
  assert.deepEqual(
    patches.map(
      (patch) =>
        typeof validatePlan(
          shorts().map((stage, index) => (index === 0 ? { ...stage, ...patch } : stage)),
        ),
    ),
    Array(8).fill("string"),
  );
});

test("06.2 dependencies reject cycles, obsolete references and lost independence", () => {
  const changes = [
    ["writer", ["critic"]],
    ["critic", ["writer"]],
    ["objection", ["writer"]],
    ["defense", []],
    ["revision", ["decision"]],
    ["revision", ["defense", "decision"]],
    ["defense", ["objection", "defense"]],
    ["followup", ["obsolete"]],
    ["decision", ["revision"]],
    ["defense", ["objection", "objection"]],
    ["writer", null],
  ] as const;
  assert.deepEqual(
    changes.map(
      ([id, needs]) =>
        typeof validatePlan(
          shorts().map((stage) => (stage.id === id ? { ...stage, needs } : stage)),
        ),
    ),
    Array(11).fill("string"),
  );
});

test("06.2 replanning preserves completed independent work with an unchanged contract", () => {
  const previous = shorts();
  const next = shorts().map((stage) =>
    stage.id === "writer" ? { ...stage, deliverable: "Different concept" } : stage,
  );
  assert.deepEqual(retained(previous, next, ["writer", "critic"]), ["critic"]);
});

test("06.2 changed prerequisites invalidate completed dependent work transitively", () => {
  const previous = shorts();
  const next = shorts().map((stage) =>
    stage.id === "writer" ? { ...stage, criteria: "A new objective" } : stage,
  );
  assert.deepEqual(
    retained(previous, next, [
      "decision",
      "revision",
      "followup",
      "defense",
      "objection",
      "critic",
      "writer",
    ]),
    ["critic"],
  );
});

test("06.2 retention depends on contracts rather than proposal or dependency ordering", () => {
  const previous = shorts();
  const next = shorts()
    .reverse()
    .map(({ needs, ...stage }) => ({ needs: [...needs].reverse(), ...stage }));
  assert.deepEqual(retained(previous, next, ["critic", "writer", "objection", "defense"]), [
    "writer",
    "critic",
    "objection",
    "defense",
  ]);
});

test("06.2 followup may be omitted and valid earlier dependencies may be added", () => {
  const plan = shorts()
    .filter((stage) => stage.id !== "followup")
    .map((stage) =>
      stage.id === "decision" ? { ...stage, needs: ["writer", "revision"] } : stage,
    );
  assert.deepEqual(validatePlan([...plan].reverse()), plan);
});

test("06.2 accepted plans and templates do not share mutable dependency arrays", () => {
  const input = shorts();
  const accepted = validatePlan(input);
  if (typeof accepted === "string") assert.fail(accepted);
  input[0]?.needs.push("critic");
  accepted[2]?.needs.push("decision");
  assert.deepEqual(
    [accepted[0]?.needs, shorts()[2]?.needs, input[2]?.needs],
    [[], ["writer", "critic"], ["writer", "critic"]],
  );
});

test("06.2 retention rejects invalid plans and never keeps a task without completed prerequisites", () => {
  const invalid = shorts().map((stage) =>
    stage.id === "writer" ? { ...stage, owner: "Director" as const } : stage,
  );
  assert.deepEqual(
    [
      retained(shorts(), invalid, ["writer"]),
      retained(shorts(), shorts(), ["objection", "defense", "unknown", "critic", "critic"]),
    ],
    [[], ["critic"]],
  );
});
test("06.2 a plan cannot put a NUL in an inference prompt", () => {
  const plan = shorts();
  const writer = plan[0];
  assert(writer);
  writer.deliverable = "Line\0break";
  assert.equal(typeof validatePlan(plan), "string");
});

test("06.2 team plans reject unapproved tools, cyclic references and unreserved peer calls", async () => {
  const { validateTeamPlan } = await import("../../src/direction/team-plan.ts");
  const plan = [
    {
      id: "w",
      owner: "Writer",
      deliverable: "Pitch",
      criteria: "One pitch",
      needs: [],
      tools: [],
      limit: 1,
    },
    {
      id: "c",
      owner: "Critic",
      deliverable: "Risk",
      criteria: "One risk",
      needs: [],
      tools: [],
      limit: 1,
    },
    {
      id: "e",
      owner: "Editor",
      deliverable: "Edit",
      criteria: "Keep the brief",
      needs: ["w", "c"],
      tools: [],
      limit: 1,
      consult: ["Critic", "Interviewer"],
    },
    {
      id: "d",
      owner: "Director",
      deliverable: "Decision",
      criteria: "Include the result",
      needs: ["e"],
      tools: [],
      limit: 1,
    },
  ];
  assert.deepEqual(validateTeamPlan(plan, 6), plan);
  assert.match(String(validateTeamPlan(plan, 5)), /remaining allowance/);
  for (const patch of [{ tools: ["shell"] }, { needs: ["d"] }, { consult: ["Editor"] }]) {
    const invalid = plan.map((step) => (step.id === "e" ? { ...step, ...patch } : step));
    assert.match(String(validateTeamPlan(invalid, 6)), /invalid role, dependency, tool or scope/);
  }
  assert.deepEqual(
    validateTeamPlan(plan, 4, validateTeamPlan(plan, 6) as ReturnType<typeof shorts>, {
      w: "event-w",
      c: "event-c",
    }),
    plan,
  );
});
