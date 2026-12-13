import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "../../src/app/index.ts";

test("03.1 creator message survives restart once at original cursor", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "room-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const app = await openApp(dir);
  const room = await app.execute({ op: "open" });
  assert.equal(room.kind, "room");
  const receipt = await app.execute({
    op: "post",
    scope: room.scope,
    id: "first",
    expected: room.cursor,
    text: "Hello",
  });
  await app.close();
  assert.equal(receipt.kind, "receipt");
  const next = await openApp(dir);
  t.after(() => next.close());
  assert.deepEqual(await next.execute({ op: "read", scope: room.scope }), {
    kind: "page",
    cursor: receipt.cursor,
    messages: [{ event: receipt.event, cursor: receipt.cursor, sender: "creator", text: "Hello" }],
  });
});

async function fixture(t: import("node:test").TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "room-"));
  const app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { force: true, recursive: true });
  });
  const room = await app.execute({ op: "open" });
  assert.equal(room.kind, "room");
  const post = { op: "post", scope: room.scope, id: "hello", expected: room.cursor, text: "hello" };
  const submit = (command: unknown) => app.execute(command);
  const read = { op: "read", scope: room.scope };
  return { post, submit, read, dir };
}
test("03.2 concurrent identical commands commit once and changed requests conflict", async (t) => {
  const { post, submit, read } = await fixture(t);
  const [a, b] = await Promise.all([submit(post), submit(post)]);
  assert.equal(a.kind, "receipt");
  assert.deepEqual(a, b);
  assert.deepEqual(await submit({ ...post, text: "changed" }), { kind: "error", code: "conflict" });
  assert.deepEqual(await submit({ ...post, id: "stale" }), { kind: "error", code: "conflict" });
  const scope = { ...post.scope, room: "foreign" };
  for (const request of [post, read])
    assert.deepEqual(await submit({ ...request, scope }), { kind: "error", code: "denied" });
  const page = await submit(read);
  assert.equal(page.kind, "page");
  assert.equal(page.messages.length, 1);
});
test("03.4 page from an exclusive cursor while new posts arrive", async (t) => {
  const { post, submit, read } = await fixture(t);
  let expected = post.expected;
  const append = async (id: string) => {
    const receipt = await submit({ ...post, id, text: id, expected });
    assert.equal(receipt.kind, "receipt");
    expected = receipt.cursor;
  };
  for (const id of ["one", "two", "three"]) await append(id);
  const page = await submit({ ...read, limit: 2 });
  assert.equal(page.kind, "page");
  assert.equal(page.cursor, expected);
  await append("four");
  const older = await submit({ ...read, before: page.messages[0]?.cursor, limit: 2 });
  assert.equal(older.kind, "page");
  assert.deepEqual(
    [...older.messages, ...page.messages].map((m) => m.text),
    ["one", "two", "three"],
  );
});
test("03.5 replay deletion receipt while revoking the underlying message", async (t) => {
  const { post, submit, read } = await fixture(t);
  const saved = await submit(post);
  assert.equal(saved.kind, "receipt");
  const target = { scope: post.scope, event: saved.event };
  assert.deepEqual(await submit({ ...target, op: "preview" }), {
    kind: "impact",
    event: saved.event,
    activeCopies: 1,
    backupRetention: "possible",
  });
  const remove = { ...target, op: "delete", confirm: true, id: "remove", expected: saved.cursor };
  const deleted = await submit(remove);
  assert.equal(deleted.kind, "receipt");
  assert.deepEqual(await submit(read), { kind: "page", cursor: deleted.cursor, messages: [] });
  assert.deepEqual(await submit(post), { kind: "error", code: "denied" });
  assert.deepEqual(await submit(remove), deleted);
});
test("03.5 local diagnostics omit content, IDs, profile paths and untrusted operation names", async (t) => {
  const marker = "invented-sensitive-marker";
  const dir = await mkdtemp(join(tmpdir(), marker));
  const logs: unknown[] = [];
  const app = await openApp(dir, (entry) => logs.push(entry));
  t.after(async () => {
    await app.close();
    await rm(dir, { force: true, recursive: true });
  });
  const room = await app.execute({ op: "open" });
  assert.equal(room.kind, "room");
  await app.execute({
    op: "post",
    scope: room.scope,
    expected: room.cursor,
    text: marker,
    id: marker,
  });
  await app.execute({ op: marker });
  assert.deepEqual(logs, [
    { operation: "open", outcome: "room" },
    { operation: "post", outcome: "receipt" },
    { operation: "unknown", outcome: "invalid" },
  ]);
});
test("03.5 refusing an existing backup destination leaves the live room usable", async (t) => {
  const { submit, dir, post } = await fixture(t);
  assert.equal((await submit({ op: "backup", destination: dir })).kind, "error");
  assert.equal((await submit(post)).kind, "receipt");
});
test("03.2 a deleted message cannot be guessed by varying the retry payload", async (t) => {
  const { submit, post } = await fixture(t);
  const saved = await submit(post);
  assert.equal(saved.kind, "receipt");
  const removed = await submit({
    op: "delete",
    scope: post.scope,
    id: "remove",
    expected: saved.cursor,
    event: saved.event,
    confirm: true,
  });
  assert.equal(removed.kind, "receipt");
  assert.deepEqual(await submit({ ...post, text: "different" }), { kind: "error", code: "denied" });
});
test("03.5 recovery images cannot create divergent message or deletion histories", async (t) => {
  const { submit, post, dir } = await fixture(t);
  const saved = await submit(post);
  assert.equal(saved.kind, "receipt");
  const destination = join(dir, "image");
  assert.equal((await submit({ op: "backup", destination })).kind, "backup");
  const restored = await openApp(destination);
  try {
    for (const request of [
      { ...post, id: "new", expected: saved.cursor },
      {
        op: "delete",
        scope: post.scope,
        id: "remove",
        expected: saved.cursor,
        event: saved.event,
        confirm: true,
      },
    ]) {
      assert.deepEqual(await restored.execute(request), { kind: "error", code: "denied" });
    }
  } finally {
    await restored.close();
  }
});

test("03.5 a missing backup parent leaves live posts and deletes available", async (t) => {
  const { submit, dir, post } = await fixture(t);
  assert.deepEqual(await submit({ op: "backup", destination: join(dir, "missing", "backup") }), {
    kind: "error",
    code: "unavailable",
  });
  const saved = await submit(post);
  assert.equal(saved.kind, "receipt");
  const result = await submit({
    op: "delete",
    scope: post.scope,
    id: "remove",
    expected: saved.cursor,
    event: saved.event,
    confirm: true,
  });
  assert.equal(result.kind, "receipt");
});
