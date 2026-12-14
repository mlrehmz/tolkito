import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openApp } from "../../src/app/index.ts";
import type { Provider } from "../../src/inference/index.ts";

async function room(t: TestContext, provider: Provider) {
  const dir = await mkdtemp(join(tmpdir(), "roles-"));
  let app = await openApp(dir, undefined, provider);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const opened = await app.execute({ op: "open" });
  assert(opened.kind === "room");
  const scope = opened.scope;
  async function feed() {
    const p = await app.execute({ op: "feed", scope, after: 0 });
    assert(p.kind === "feed");
    return p.events;
  }
  async function until(type: string, n = 1) {
    for (let i = 0; i < 300; i++) {
      const events = await feed();
      if (events.filter((e) => e.type === type).length >= n) return events;
      await delay(10);
    }
    throw Error(`Missing ${type}`);
  }
  let index = 0;
  async function issue(input: object) {
    const command = {
      op: "send",
      id: String(++index),
      expected: (await feed()).length,
      scope,
      ...input,
    };
    const result = await app.execute(command);
    assert.equal(result.kind, "receipt", JSON.stringify(result));
    return { ...result, command };
  }
  return {
    issue,
    scope,
    feed,
    until,
    execute: (r: unknown) => app.execute(r),
    async restart() {
      await app.close();
      app = await openApp(dir, undefined, provider);
    },
  };
}
test("05.1 one Writer invitation produces one attributed answer", async (t) => {
  const calls: string[] = [];
  const s = await room(t, {
    model: "fixture",
    async *stream({ brief }) {
      calls.push(brief);
      yield { type: "delta", text: "Ending.", sequence: 1 };
      yield { type: "done", tokens: 1 };
    },
  });
  await s.issue({ text: "Write", recipients: ["Writer"] });
  const history = await s.until("completed");
  assert.equal(calls.length, 1);
  assert.equal(history[1]?.generation?.brief, calls[0]);
  for (const name of ["Writer", "Editor", "Director", "Critic", "Interviewer"])
    assert(calls[0]?.includes(name), name);
  assert.equal(history[2]?.sender, "Writer");
  assert.deepEqual(history[0]?.recipients, ["Writer"]);
  assert.equal(history[1]?.generation?.scope.thread, s.scope.thread);
});
test("05.1 cancelling a busy Writer preserves the addressed Critic", async (t) => {
  const calls: string[] = [];
  const s = await room(t, {
    model: "fixture",
    async *stream({ text, signal }) {
      calls.push(text);
      if (text === "Write" && !signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      yield { type: "done", tokens: 2 };
    },
  });
  const first = await s.issue({ recipients: ["Writer"], text: "Write" });
  await s.until("running");
  await s.issue({ recipients: ["Critic"], text: "Review" });
  assert.deepEqual(calls, ["Write"]);
  await s.issue({ op: "cancel", task: first.event });
  const history = await s.until("completed");
  assert.deepEqual(calls, ["Write", "Review"]);
  assert.equal(history.at(-1)?.sender, "Critic");
  await s.restart();
  assert.deepEqual(await s.feed(), history);
});
test("05.3 repeated mentions and delivery invite each recipient exactly once", async (t) => {
  const calls: string[] = [];
  const s = await room(t, {
    model: "fixture",
    async *stream({ brief }) {
      calls.push(brief);
      yield { type: "done", tokens: 1 };
    },
  });
  const first = await s.issue({ text: "@Editor @Critic @Editor look" });
  const history = await s.until("completed");
  assert.deepEqual(history[0]?.recipients, ["Editor", "Critic"]);
  await s.until("completed", 2);
  await s.restart();
  assert.deepEqual(await s.execute(first.command), {
    kind: "receipt",
    cursor: first.cursor,
    event: first.event,
  });
  assert.equal(calls.length, 2);
  for (const brief of calls) assert.match(brief, /Invited: Editor, Critic/);
});
test("05.3 reply uses only the addressed output and independent proposals exclude it", async (t) => {
  const calls: string[] = [];
  const s = await room(t, {
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      yield { type: "delta", text: "Private idea", sequence: 1 };
      yield { type: "done", tokens: 3 };
    },
  });
  await s.issue({ text: "Draft", recipients: ["Editor"] });
  const replyTo = (await s.until("completed")).at(-1)?.event;
  await s.issue({ text: "Why?", replyTo });
  const events = await s.until("completed", 2);
  assert.equal(events.at(-1)?.sender, "Editor");
  assert.match(calls[1] ?? "", /Private idea/);
  await s.issue({
    text: "Another",
    replyTo,
    independent: true,
    recipients: ["Writer", "Critic", "Writer"],
  });
  const end = await s.until("completed", 4);
  assert.deepEqual(calls.slice(2), ["Another", "Another"]);
  assert.deepEqual(
    end.filter((e) => e.generation?.independent).map((e) => e.generation?.sources?.length),
    [1, 1],
  );
});
test("05.3 routing never authorizes invented roles, foreign scopes or arbitrary sources", async (t) => {
  const s = await room(t, {
    model: "fixture",
    stream() {
      throw Error("unexpected call");
    },
  });
  for (const fields of [
    { sender: "Director" },
    { recipients: ["Admin"] },
    { replyTo: "missing" },
    { scope: { ...s.scope, thread: "wrong" } },
    { text: "@unknown" },
    { pin: { version: 2 } },
  ]) {
    assert.equal(
      (
        await s.execute({
          op: "send",
          scope: s.scope,
          id: "guess",
          expected: 0,
          text: "Hello",
          ...fields,
        })
      ).kind,
      "error",
    );
  }
  assert.deepEqual(await s.feed(), []);
});
