import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { watch } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openApp } from "../../src/app/index.ts";
import type { Result } from "../../src/studio/contracts.ts";

async function profile(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), "room-storage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("03.4 one profile rejects a second live owner and reopens after release", async (t) => {
  const dir = await profile(t);
  const first = await openApp(dir);
  await assert.rejects(openApp(dir), /unavailable/);
  assert.equal((await first.execute({ op: "open" })).kind, "room");
  await first.close();
  const second = await openApp(dir);
  await second.close();
});

for (const mode of ["crash", "full"]) {
  test(`03.${mode === "crash" ? "4" : "5"} ${mode} at commit preserves a complete outcome and prior content`, {
    timeout: 15_000,
  }, async (t) => {
    const dir = await profile(t);
    const fault = join(dir, "fault");
    await mkdir(fault);
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        "--import",
        fileURLToPath(new URL("./storage-preload.ts", import.meta.url)),
        fileURLToPath(new URL("./storage-child.ts", import.meta.url)),
        dir,
      ],
      {
        env: { ROOM_FAULT_DIR: fault, ROOM_FAULT_MODE: mode },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    const exited = once(child, "exit");
    t.after(async () => {
      child.kill("SIGKILL");
      await exited;
    });
    const [ready] = (await once(child, "message")) as [
      { kind: string; room: Extract<Result, { kind: "room" }> },
    ];
    assert.equal(ready.kind, "ready");
    const watcher = watch(fault);
    t.after(() => watcher.close());
    const barrier = new Promise<void>((resolve) =>
      watcher.on("change", (_event, name) => {
        if (name === "barrier") resolve();
      }),
    );
    const result = mode === "full" ? once(child, "message") : undefined;
    child.send("commit");
    await barrier;
    watcher.close();
    if (mode === "crash") child.kill("SIGKILL");
    else {
      assert.ok(result);
      const [failed] = (await result) as [{ outcome: Result; after: Result; durable: Result }];
      assert.deepEqual(failed.outcome, { kind: "error", code: "unavailable" });
      assert.deepEqual(failed.after, { kind: "error", code: "unavailable" });
      assert.equal(failed.durable.kind, "page");
      assert.deepEqual(
        failed.durable.messages.map((message) => message.text),
        ["Prior durable content"],
      );
    }
    await exited;
    const app = await openApp(dir);
    t.after(() => app.close());
    const page = await app.execute({ op: "read", scope: ready.room.scope });
    assert.equal(page.kind, "page");
    assert.deepEqual(
      page.messages.map((message) => message.text),
      ["Prior durable content"],
    );
    const retry = await app.execute({
      op: "post",
      scope: ready.room.scope,
      id: "interrupted",
      expected: ready.room.cursor,
      text: "Atomic message",
    });
    assert.equal(retry.kind, "receipt");
    assert.deepEqual(
      await app.execute({
        op: "post",
        scope: ready.room.scope,
        id: "interrupted",
        expected: ready.room.cursor,
        text: "Atomic message",
      }),
      retry,
    );
    const final = await app.execute({ op: "read", scope: ready.room.scope });
    assert.equal(final.kind, "page");
    assert.deepEqual(
      final.messages.map((message) => message.text),
      ["Prior durable content", "Atomic message"],
    );
  });
}

test("03.5 backup restores separately and current deletion revokes restored text", async (t) => {
  const dir = await profile(t);
  const original = await openApp(dir);
  t.after(() => original.close());
  const room = await original.execute({ op: "open" });
  assert.equal(room.kind, "room");
  const receipt = await original.execute({
    op: "post",
    scope: room.scope,
    id: "message",
    expected: 0,
    text: "Private backup marker",
  });
  assert.equal(receipt.kind, "receipt");
  const destination = join(dir, "backup");
  assert.deepEqual(await original.execute({ op: "backup", destination }), { kind: "backup" });
  const restored = await openApp(destination);
  t.after(() => restored.close());
  const before = await restored.execute({ op: "read", scope: room.scope });
  assert.equal(before.kind, "page");
  assert.equal(before.messages[0]?.text, "Private backup marker");
  assert.equal(
    (
      await original.execute({
        op: "delete",
        scope: room.scope,
        id: "delete",
        expected: receipt.cursor,
        event: receipt.event,
        confirm: true,
      })
    ).kind,
    "receipt",
  );
  assert.deepEqual(await restored.execute({ op: "read", scope: room.scope }), {
    kind: "page",
    cursor: receipt.cursor + 1, // The image publishes a deletion for incremental readers.
    messages: [],
  });
});

test("03.5 incompatible and unsupported upgrade schemas preserve prior content", async (t) => {
  const dir = await profile(t);
  let app = await openApp(dir);
  const room = await app.execute({ op: "open" });
  assert.equal(room.kind, "room");
  await app.execute({ op: "post", scope: room.scope, id: "prior", expected: 0, text: "Preserved" });
  await app.close();
  for (const version of [2, 0]) {
    const fixture = new DatabaseSync(join(dir, "room.sqlite"));
    fixture.exec(`PRAGMA user_version=${version}`);
    fixture.close();
    await assert.rejects(openApp(dir), /unavailable/);
    const repairFixture = new DatabaseSync(join(dir, "room.sqlite"));
    repairFixture.exec("PRAGMA user_version=1");
    repairFixture.close();
    app = await openApp(dir);
    const page = await app.execute({ op: "read", scope: room.scope });
    assert.equal(page.kind, "page");
    assert.equal(page.messages[0]?.text, "Preserved");
    await app.close();
  }
});

test("03.5 restore refuses an unavailable or replaced source identity", async (t) => {
  const root = await profile(t);
  const source = join(root, "source");
  let original = await openApp(source);
  const room = await original.execute({ op: "open" });
  assert.equal(room.kind, "room");
  await original.execute({
    op: "post",
    scope: room.scope,
    id: "old",
    expected: 0,
    text: "Old private content",
  });
  const destination = join(root, "backup");
  assert.equal((await original.execute({ op: "backup", destination })).kind, "backup");
  await original.close();
  await rename(source, join(root, "moved"));
  await assert.rejects(openApp(destination), /unavailable/);
  original = await openApp(source);
  await assert.rejects(openApp(destination), /unavailable/);
  await original.close();
});
