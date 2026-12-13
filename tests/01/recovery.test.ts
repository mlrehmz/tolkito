import assert from "node:assert/strict";
import { test } from "node:test";
import { scenario } from "../../labs/durability/driver.ts";
import { correction, first, late } from "../fixtures/interruption/f1.ts";

const writer = { op: "submit", task: "Writer" } as const;
const batch = { op: "batch", attempt: 1, seq: 1, text: first } as const;
const crash = { op: "crash" } as const;
const read = { op: "read" } as const;
test("01.1 committed sentence survives process loss once", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, crash);
  assert.deepEqual((await lab.run(read))[0]?.transcript, ["The bus stopped."]);
});
test("01.1 two reads leave inherited work held without dispatch", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, crash);
  const views = await lab.run(read, read);
  assert.deepEqual([views.map((v) => v.held), lab.requests.length], [[["Writer"], ["Writer"]], 1]);
});
const steer = { op: "steer", attempt: 1, text: correction } as const;
test("01.1 correction survives immediate termination", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, steer, crash);
  assert.deepEqual((await lab.run(read))[0]?.corrections, ["Change the ending."]);
});
test("01.2 crash inside batch transaction hides unsaved text", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, { ...batch, fault: "before" });
  assert.deepEqual((await lab.run(read))[0]?.transcript, []);
});
test("01.2 postcommit crash restores partial batch", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, { ...batch, fault: "after" });
  assert.deepEqual((await lab.run(read))[0]?.transcript, ["The bus stopped."]);
});
const finish = { op: "complete", attempt: 1 } as const;
test("01.2 crash inside completion retains interrupted status", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, { ...finish, fault: "before" });
  assert.deepEqual((await lab.run(read))[0]?.held, ["Writer"]);
});
test("01.2 committed completion survives lost notification", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, { ...finish, fault: "after" });
  assert.deepEqual((await lab.run(read))[0]?.results, [1]);
});
test("01.2 duplicate terminal delivery yields one result", async (t) => {
  const lab = scenario(t);
  assert.deepEqual((await lab.run(writer, batch, finish, finish, read))[0]?.results, [1]);
});
test("01.2 replay after missed batch delivers once", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, { ...batch, fault: "after" });
  const [page] = await lab.run({ op: "read", after: 0 });
  const [next] = await lab.run({ op: "read", after: page?.cursor ?? 0 });
  assert.deepEqual([page?.transcript, next?.transcript], [["The bus stopped."], []]);
});
const unavailable = { op: "unavailable" } as const;
test("01.2 failed batch write leaves viewer at last saved cursor", async (t) => {
  const lab = scenario(t);
  const [view] = await lab.run(
    writer,
    batch,
    unavailable,
    { ...batch, seq: 2, text: "Unsaved." },
    read,
  );
  assert.deepEqual(
    [view?.error, view?.cursor, view?.transcript],
    ["storage", 1, ["The bus stopped."]],
  );
});
const old = { ...batch, seq: 2, text: late };
test("01.3 late output cannot publish after correction", async (t) => {
  const lab = scenario(t);
  const [view] = await lab.run(writer, batch, steer, old, finish, read);
  assert.deepEqual([view?.transcript, view?.results], [["The bus stopped."], []]);
});
const critic = { op: "submit", task: "Critic" } as const;
test("01.3 unrelated queue survives interruption and restart", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, critic, steer, old, crash);
  const [view] = await lab.run(read);
  assert.deepEqual([view?.queued, lab.requests.map((r) => r.task)], [["Critic"], ["Writer"]]);
});
test("01.3 correction stales dependent review only", async (t) => {
  const lab = scenario(t);
  const [view] = await lab.run(
    writer,
    batch,
    critic,
    { op: "submit", task: "Review", dependsOn: 1 },
    steer,
    read,
  );
  assert.deepEqual([view?.stale, view?.queued], [["Review"], ["Critic"]]);
});
const greeting = { op: "submit", task: "Greeting" } as const;
const idle = { op: "idle" } as const;
test("01.3 greeting after restart never releases old queue", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, critic, crash);
  const [view] = await lab.run(greeting, { op: "complete", attempt: 2 }, idle, read);
  assert.deepEqual(
    [lab.requests.map((r) => r.task), view?.held],
    [
      ["Writer", "Greeting"],
      ["Writer", "Critic"],
    ],
  );
});
const release = { op: "authorize", attempt: 1 } as const;
test("01.3 selected recovery allocates one fresh attempt", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, critic, crash);
  await lab.run(release, release, old, read);
  assert.deepEqual(
    lab.requests.map((r) => [r.task, r.attempt]),
    [
      ["Writer", 1],
      ["Writer", 2],
    ],
  );
});
const general = { op: "recover" } as const;
test("01.3 general recovery excludes paused and cancelled tasks", async (t) => {
  const lab = scenario(t);
  await lab.run(
    writer,
    batch,
    critic,
    { op: "stop", task: "Critic", state: "paused" },
    { op: "submit", task: "Editor" },
    { op: "stop", task: "Editor", state: "cancelled" },
    { op: "submit", task: "Other" },
    crash,
  );
  const [view] = await lab.run(general, idle, { op: "complete", attempt: 2 }, idle, read);
  assert.deepEqual(
    [lab.requests.map((r) => r.task), view?.paused, view?.cancelled],
    [["Writer", "Other"], ["Critic"], ["Editor"]],
  );
});
test("01.3 steering holds slot until provider termination", async (t) => {
  const lab = scenario(t);
  const [before, after] = await lab.run(
    writer,
    batch,
    steer,
    critic,
    idle,
    read,
    finish,
    idle,
    read,
  );
  assert.deepEqual([before?.queued, after?.queued], [["Critic"], []]);
});
const lost = { ...writer, loseAck: true };
test("01.4 unknown acceptance remains held through unrelated work", async (t) => {
  const lab = scenario(t);
  await lab.run(lost);
  const [, view] = await lab.run(
    read,
    greeting,
    { op: "complete", attempt: 2 },
    general,
    idle,
    release,
    idle,
    read,
  );
  assert.deepEqual(
    [lab.requests.map((r) => r.task), view?.uncertain],
    [["Writer", "Greeting"], [1]],
  );
});
test("01.4 approved risk retry preserves original uncertainty", async (t) => {
  const lab = scenario(t);
  await lab.run(lost);
  const retry = { op: "acceptDuplicateRisk", attempt: 1 } as const;
  const [view] = await lab.run(retry, retry, read);
  assert.deepEqual([lab.requests.map((r) => r.attempt), view?.uncertain], [[1, 2], [1]]);
});
test("01.5 slow reader drains bounded pages without a gap", async (t) => {
  const lab = scenario(t);
  const second = { ...batch, seq: 2, text: "Doors opened." };
  const third = { ...batch, seq: 3, text: "Nobody got off." };
  await lab.run(writer, batch, second, third, finish, crash);
  const [a] = await lab.run({ op: "read", limit: 2 });
  const [b] = await lab.run({ op: "read", after: a?.cursor ?? 0, limit: 2 });
  assert.deepEqual(
    [a?.transcript, b?.transcript],
    [["The bus stopped.", "Doors opened."], ["Nobody got off."]],
  );
});
test("01.5 same submission after restart has one effect", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, writer, batch, finish, crash);
  const [view] = await lab.run(writer, idle, read);
  assert.deepEqual([lab.requests.length, view?.queued, view?.results], [1, [], [1]]);
});
test("01.5 unavailable storage blocks all dispatch and reports unsaved intent", async (t) => {
  const lab = scenario(t);
  const [view] = await lab.run(unavailable, writer, greeting, idle, read);
  assert.deepEqual([view?.error, lab.requests, view?.blocked], ["storage", [], true]);
});
test("01.2 duplicate batch does not advance the cursor", async (t) => {
  const lab = scenario(t);
  const [view] = await lab.run(writer, batch, batch, read);
  assert.deepEqual([view?.transcript, view?.cursor], [["The bus stopped."], 1]);
});
test("01.2 committed output cannot skip a batch", async (t) => {
  const lab = scenario(t);
  const [view] = await lab.run(writer, batch, { ...batch, seq: 3, text: "Too soon." }, read);
  assert.deepEqual(view?.transcript, ["The bus stopped."]);
});
test("01.3 general recovery cannot run review of unfinished output", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, { op: "submit", task: "Review", dependsOn: 1 }, crash);
  await lab.run(general, idle, read);
  assert.deepEqual(
    lab.requests.map((r) => r.task),
    ["Writer"],
  );
});
test("01.2 recovered partial text stays labeled after a new attempt", async (t) => {
  const lab = scenario(t);
  await lab.run(writer, batch, crash);
  const [view] = await lab.run(release, old, read);
  assert.deepEqual([view?.transcript, view?.partialAttempts], [["The bus stopped."], [1]]);
});
