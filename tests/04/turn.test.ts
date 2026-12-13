import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "../../src/app/index.ts";

test("04.1 F1 send commits a Writer task", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "turn-"));
  const app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const room = await app.execute({ op: "open" });
  assert(room.kind === "room");
  const send = {
    op: "send",
    id: "first",
    scope: room.scope,
    expected: 0,
    text: "Write the ending.",
  };
  const receipt = await app.execute(send);
  assert.equal(receipt.kind, "receipt");
});
test("04.1 F1 feed publishes committed ordered text and terminal once", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "turn-"));
  const app = await openApp(dir, undefined, {
    model: "fixture",
    async *stream() {
      yield { type: "delta", sequence: 1, text: "The bus stopped." };
      yield { type: "delta", sequence: 1, text: "The bus stopped." };
      yield { type: "done", tokens: 4 };
      yield { type: "done", tokens: 4 };
    },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const room = await app.execute({ op: "open" });
  assert(room.kind === "room");
  const send = {
    op: "send",
    id: "first",
    scope: room.scope,
    expected: 0,
    text: "Write the ending.",
  };
  await app.execute(send);
  for (let i = 0; i < 30; i++) {
    const page = await app.execute({ op: "feed", scope: room.scope, after: 0 });
    assert(page.kind === "feed");
    if (page.events.length >= 4 || i === 29) {
      assert.deepEqual(
        page.events.map((e) => e.type),
        ["queued", "running", "batch", "completed"],
      );
      assert.equal(page.events[2]?.text, "The bus stopped.");
      assert.equal(page.events[1]?.generation?.input, page.events[0]?.event);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});
test("04.5 manual sessions report Writer unavailable without probing an endpoint", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "manual-"));
  const app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  assert.deepEqual(await app.execute({ op: "capabilities" }), {
    kind: "capabilities",
    writer: false,
  });
});
test("04.2 recovery images expose committed Writer history without mutation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "image-"));
  const app = await openApp(dir, undefined, {
    model: "fixture",
    async *stream() {
      yield { type: "delta", text: "Durable", sequence: 1 };
      yield { type: "done", tokens: 2 };
    },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const room = await app.execute({ op: "open" });
  assert(room.kind === "room");
  const scope = room.scope;
  await app.execute({ op: "send", scope, expected: 0, id: "first", text: "Write" });
  const feed = { op: "feed", scope, after: 0 };
  for (let i = 0; i < 100; i++) {
    const page = await app.execute(feed);
    if (page.kind === "feed" && page.cursor === 4) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const history = await app.execute(feed);
  assert(history.kind === "feed" && history.events[2]?.text === "Durable");
  const destination = join(dir, "restore");
  assert.equal((await app.execute({ op: "backup", destination })).kind, "backup");
  const image = await openApp(destination);
  try {
    assert.deepEqual(await image.execute(feed), history);
    assert.deepEqual(
      await image.execute({ op: "send", scope, expected: 4, id: "second", text: "Write" }),
      { kind: "error", code: "denied" },
    );
  } finally {
    await image.close();
  }
});

test("04.3 recovery readers replay a source deletion exactly once after their saved cursor", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "image-feed-"));
  const app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const room = await app.execute({ op: "open" });
  assert(room.kind === "room");
  const { scope } = room;
  const note = await app.execute({
    op: "post",
    scope,
    expected: 0,
    id: "first",
    text: "Revoked note",
  });
  assert(note.kind === "receipt");
  const destination = join(dir, "restore");
  assert.equal((await app.execute({ op: "backup", destination })).kind, "backup");
  const image = await openApp(destination);
  try {
    const feed = { op: "feed", scope, after: 0 };
    const initial = await image.execute(feed);
    assert(initial.kind === "feed" && initial.events[0]?.text === "Revoked note");
    assert.equal(
      (
        await app.execute({
          op: "delete",
          scope,
          id: "remove",
          expected: 1,
          confirm: true,
          event: note.event,
        })
      ).kind,
      "receipt",
    );
    const query = { ...feed, after: initial.cursor };
    const update = await image.execute(query);
    assert(update.kind === "feed");
    assert.deepEqual(
      update.events.map((e) => [e.type, e.task]),
      [["deleted", note.event]],
    );
    assert.deepEqual(await image.execute(query), update);
    assert.deepEqual(await image.execute({ ...feed, after: update.cursor }), {
      kind: "feed",
      cursor: update.cursor,
      events: [],
    });
    assert(!JSON.stringify(await image.execute(feed)).includes("Revoked note"));
  } finally {
    await image.close();
  }
});
