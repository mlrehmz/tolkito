import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openApp } from "../../src/app/index.ts";
import type { Provider } from "../../src/inference/index.ts";
import type { FeedEvent } from "../../src/studio/contracts.ts";

async function setup(t: TestContext, provider?: Provider) {
  const dir = await mkdtemp(join(tmpdir(), "race-"));
  let app = await openApp(dir, undefined, provider);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const room = await app.execute({ op: "open" });
  assert(room.kind === "room");
  const scope = room.scope;
  async function feed(after = 0) {
    const page = await app.execute({ op: "feed", scope, after });
    assert(page.kind === "feed");
    return page;
  }
  async function until(type: string, count = 1) {
    let events: FeedEvent[] = [];
    for (let i = 0; i < 200; i++) {
      events = (await feed()).events;
      if (events.filter((e) => e.type === type).length >= count) return events;
      await delay(10);
    }
    throw new Error(JSON.stringify(events));
  }
  let n = 0;
  async function issue(op: string, body: object = {}) {
    const result = await app.execute({
      op,
      scope,
      expected: (await feed()).cursor,
      id: `cmd${++n}`,
      ...body,
    });
    assert.equal(result.kind, "receipt", op + JSON.stringify(result));
    return result.event;
  }
  return {
    issue,
    feed,
    until,
    scope,
    execute: (input: unknown) => app.execute(input),
    async restart(next?: Provider) {
      await app.close();
      app = await openApp(dir, undefined, next);
    },
  };
}
function latch() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}
test("04.2 F1 steering revokes immediately and holds slot until acknowledged", async (t) => {
  const gate = latch();
  const calls: string[] = [];
  const s = await setup(t, {
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      if (calls.length === 1) {
        yield { type: "delta", text: "The bus stopped.", sequence: 1 };
        await gate.wait;
        yield { type: "delta", text: "Wrong ending.", sequence: 2 };
      }
      yield { type: "done", tokens: 5 };
    },
  });
  const task = await s.issue("send", { text: "First" });
  await s.until("batch");
  await s.issue("send", { text: "Review", dependsOn: task });
  await s.issue("send", { text: "Other" });
  await s.issue("steer", { task, text: "Change ending" });
  await delay(60);
  assert.deepEqual(calls, ["First"]);
  gate.release();
  const events = await s.until("completed");
  assert.deepEqual(calls, ["First", "Other"]);
  assert.deepEqual(
    events.filter((e) => e.type === "batch").map((e) => e.text),
    ["The bus stopped."],
  );
  assert(events.some((e) => e.type === "stale"));
  assert(events.some((e) => e.type === "interrupted"));
});
test("04.2 inherited queue stays held across reads and greeting until selective resume", async (t) => {
  const s = await setup(t);
  const task = await s.issue("send", { text: "first" });
  const pause = await s.issue("send", { text: "paused" });
  await s.issue("pause", { task: pause });
  const cancel = await s.issue("send", { text: "cancel" });
  await s.issue("send", { text: "dependent", dependsOn: cancel });
  await s.issue("cancel", { task: cancel });
  const calls: string[] = [];
  await s.restart({
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      yield { type: "done", tokens: 1 };
    },
  });
  await s.feed();
  await s.feed();
  await s.issue("post", { text: "Hi" });
  const page = await s.feed();
  assert.equal(page.events.at(-2)?.type, "held");
  assert.equal(page.events.filter((e) => e.type === "cancelled").length, 2);
  assert.deepEqual(calls, []);
  await s.issue("resume", { task });
  await s.until("completed");
  assert.deepEqual(calls, ["first"]);
});
test("04.2 stale stop receipt cannot cancel a fresh attempt", async (t) => {
  const first = latch(),
    second = latch();
  const signals: AbortSignal[] = [];
  const s = await setup(t, {
    model: "fixture",
    async *stream({ signal }) {
      signals.push(signal);
      await (signals.length === 1 ? first : second).wait;
      yield { type: "done", tokens: 3 };
    },
  });
  const task = await s.issue("send", { text: "first" });
  await s.until("running");
  const stop = { op: "stop", task, id: "stop", scope: s.scope, expected: 2 };
  const receipt = await s.execute(stop);
  first.release();
  await s.until("interrupted");
  await s.issue("resume", { task });
  await s.until("running", 2);
  assert.deepEqual(await s.execute(stop), receipt);
  assert.equal(signals[1]?.aborted, false);
  second.release();
  await s.until("completed");
});
test("04.2 stop remains available while a committed batch is in flight to the client", async (t) => {
  const gate = latch();
  const s = await setup(t, {
    model: "fixture",
    async *stream() {
      yield { type: "delta", text: "Saved.", sequence: 1 };
      await gate.wait;
      yield { type: "done", tokens: 4 };
    },
  });
  const task = await s.issue("send", { text: "First" });
  await s.until("batch");
  await s.issue("stop", { task, expected: 2 });
  gate.release();
  await s.until("interrupted");
});
test("04.3 saturated read queue reserves capacity and prioritizes stop", async (t) => {
  const s = await setup(t);
  const task = await s.issue("send", { text: "First" });
  const order: string[] = [];
  const reads = Array.from({ length: 135 }, () =>
    s.execute({ op: "feed", scope: s.scope, after: 0 }).then((result) => {
      if (result.kind === "feed") order.push("read");
      return result;
    }),
  );
  const stop = await s.execute({ op: "stop", task, scope: s.scope, expected: 1, id: "stop" });
  order.push("stop");
  assert.equal(stop.kind, "receipt");
  assert((await Promise.all(reads)).some((result) => result.kind === "error"));
  assert(order.indexOf("stop") < 3);
});
test("04.2 a correction survives restart and binds the selected fresh attempt", async (t) => {
  const s = await setup(t);
  const task = await s.issue("send", { text: "Old ending" });
  const correction = await s.issue("steer", { task, text: "New ending" });
  const calls: string[] = [];
  await s.restart({
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      yield { type: "done", tokens: 1 };
    },
  });
  await s.issue("resume", { task });
  const events = await s.until("completed");
  assert.deepEqual(calls, ["New ending"]);
  assert.equal(events.find((e) => e.type === "running")?.generation?.input, correction);
});
test("04.2 unknown dispatch needs consent and cannot reuse an attempt or its partial output", async (t) => {
  const calls: string[] = [];
  const provider: Provider = {
    model: "fixture",
    async *stream({ attempt }) {
      calls.push(attempt);
      if (calls.length === 1) {
        yield { type: "delta", text: "Saved first.", sequence: 1 };
        yield { type: "delta", text: "Skipped.", sequence: 3 };
      }
      yield { type: "done", tokens: 3 };
    },
  };
  const s = await setup(t, provider);
  const task = await s.issue("send", { text: "First" });
  await s.until("uncertain");
  await s.restart(provider);
  await s.issue("send", { text: "Other" });
  await delay(50);
  assert.equal(calls.length, 1);
  assert.equal(
    (
      await s.execute({
        op: "resume",
        task,
        scope: s.scope,
        id: "unsafe",
        expected: (await s.feed()).cursor,
      })
    ).kind,
    "error",
  );
  await s.issue("confirm", { task });
  const history = await s.until("completed", 2);
  assert.equal(new Set(calls).size, 3);
  assert.deepEqual(
    history.filter((e) => e.type === "batch").map((e) => [e.attempt, e.text]),
    [[calls[0], "Saved first."]],
  );
  assert.equal(history.filter((e) => e.type === "uncertain").length, 1);
});
test("04.3 bounded replay never skips the tail of a large history", async (t) => {
  const s = await setup(t);
  for (let i = 0; i < 70; i++) await s.issue("post", { text: String(i) });
  const page = await s.feed();
  assert.equal(page.events.length, 64);
  assert.equal(page.cursor, 70);
  const tail = await s.feed(page.events.at(-1)?.cursor);
  assert.deepEqual(
    [...page.events, ...tail.events].map((e) => e.cursor),
    Array.from({ length: 70 }, (_, i) => i + 1),
  );
  assert.deepEqual(await s.execute({ op: "feed", scope: s.scope, after: 71 }), {
    kind: "error",
    code: "conflict",
  });
});
test("04.2 room pause blocks dispatch across new work until explicitly lifted", async (t) => {
  const calls: string[] = [];
  const s = await setup(t, {
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      yield { type: "done", tokens: 1 };
    },
  });
  await s.issue("pauseRoom");
  await s.issue("send", { text: "Later" });
  await delay(60);
  assert.deepEqual(calls, []);
  await s.issue("resumeRoom");
  await s.until("completed");
  assert.deepEqual(calls, ["Later"]);
});
