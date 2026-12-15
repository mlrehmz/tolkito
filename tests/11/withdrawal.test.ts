import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openStore } from "../../src/store/index.ts";
import type { Scope } from "../../src/studio/contracts.ts";

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "branch-memory-"));
  let store = await openStore(dir);
  t.after(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await store.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const main = root.scope;
  const saved = await store.execute({
    op: "memory",
    scope: main,
    expected: 0,
    id: "save",
    action: {
      kind: "save",
      id: "lantern",
      source: "original",
      text: "The lamp is indigo.",
      section: "body",
      links: [],
    },
  });
  assert.equal(saved.kind, "receipt");
  async function feed(scope: Scope) {
    const page = await store.execute({ op: "feed", scope, after: 0 });
    assert.equal(page.kind, "feed");
    return page;
  }
  return {
    main,
    feed,
    async restart() {
      await store.close();
      store = await openStore(dir);
    },
    async fork(scope: Scope, name: string) {
      const expected = (await feed(scope)).cursor;
      const result = await store.execute({
        op: "fork",
        scope,
        expected,
        cutoff: expected,
        id: name,
        name,
      });
      assert.equal(result.kind, "receipt");
      const child = await store.execute({ op: "open", timeline: result.event });
      assert.equal(child.kind, "room");
      return child.scope;
    },
    async remove(scope: Scope) {
      const result = await store.execute({
        op: "memory",
        scope,
        expected: (await feed(scope)).cursor,
        id: "remove",
        action: { kind: "remove", id: "lantern", confirm: true },
      });
      assert.equal(result.kind, "receipt");
    },
    async queue(scope: Scope) {
      const result = await store.execute({
        op: "send",
        scope,
        id: "ask",
        expected: (await feed(scope)).cursor,
        text: "Describe the lamp using lantern",
      });
      assert.equal(result.kind, "receipt");
    },
    async claim() {
      const result = await store.internal({ op: "claim", local: true, model: "fixture" });
      assert.equal(result.kind, "claim");
      return result;
    },
    async finish(attempt: string) {
      await store.internal({
        op: "publish",
        attempt,
        text: "An indigo lantern glows.",
        sequence: 1,
      });
      await store.internal({ op: "finish", attempt, tokens: 8 });
    },
  };
}

test("11.5 dispatch rechecks inherited evidence before a queued child gets the slot", async (t) => {
  const r = await setup(t);
  const child = await r.fork(r.main, "child");
  await r.queue(child);
  await r.remove(r.main);
  const task = await r.claim();
  assert.doesNotMatch(task.text, /indigo/);
});

test("11.5 child memory removal masks inherited output only in that subtree after restart", async (t) => {
  const r = await setup(t);
  await r.queue(r.main);
  const task = await r.claim();
  assert.match(task.text, /indigo/);
  await r.finish(task.attempt);
  const child = await r.fork(r.main, "child");
  const sibling = await r.fork(r.main, "sibling");
  await r.remove(child);
  const nested = await r.fork(child, "nested");
  await r.restart();
  for (const scope of [child, nested]) {
    const events = (await r.feed(scope)).events;
    assert.ok(!events.some((event) => event.generation));
    assert.ok(!events.some((event) => event.text?.includes("indigo")));
  }
  for (const scope of [r.main, sibling]) {
    const events = (await r.feed(scope)).events;
    assert.ok(events.some((event) => event.text === "An indigo lantern glows."));
    assert.ok(events.some((event) => event.generation?.evidence?.used[0]?.id === "lantern"));
  }
});
