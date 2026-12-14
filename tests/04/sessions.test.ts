import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { sessions } from "../../src/app/sessions.ts";

test("04 named sessions persist and only open registered rooms", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "room-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ids: string[] = [];
  const run = sessions(dir, async (id) => {
    ids.push(id);
  });
  const second = sessions(dir, async () => {});
  await run("home", { action: "create", title: "Second" });
  assert.equal(ids.length, 1);
  await second("home", { action: "rename", title: "First" });
  const list = await sessions(dir, async () => {})("home", { action: "list" });
  assert.equal(list.items[1]?.title, "Second");
  const lease = new DatabaseSync(join(dir, ".sessions-owner.sqlite"));
  try {
    lease.exec("BEGIN EXCLUSIVE");
    await assert.rejects(second("home", { action: "create", title: "Overlapping write" }));
  } finally {
    lease.close();
  }
  assert.equal((await run("home", { action: "list" })).items.length, 2);
  await assert.rejects(run("home", { action: "open", id: "../private" }));
});
