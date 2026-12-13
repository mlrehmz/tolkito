import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { openApp } from "../../src/app/index.ts";

const script = (name: string) => fileURLToPath(new URL(name, import.meta.url));
for (const [cut, mode, expected] of [
  [1, "full", []],
  [3, "full", ["queued", "running", "uncertain"]],
  [3, "before", ["queued", "running", "uncertain"]],
  [3, "after", ["queued", "running", "batch", "uncertain"]],
  [4, "before", ["queued", "running", "batch", "uncertain"]],
  [4, "after", ["queued", "running", "batch", "completed"]],
] as const) {
  test(`04.2 process loss or failed storage ${mode} at commit ${cut}`, {
    timeout: 20000,
  }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "loss-"));
    await (await openApp(dir)).close();
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        "--import",
        script("./crash-preload.ts"),
        script("./crash-child.ts"),
      ],
      {
        env: { PROFILE: dir, CUT: String(cut), MODE: mode },
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      },
    );
    const exit = once(child, "exit");
    t.after(async () => {
      child.kill("SIGKILL");
      await exit;
      await rm(dir, { recursive: true, force: true });
    });
    const messages: unknown[] = [];
    child.on("message", (m) => messages.push(m));
    for (let i = 0; i < 1000 && !existsSync(join(dir, "barrier")) && child.exitCode === null; i++)
      await delay(10);
    assert(existsSync(join(dir, "barrier")));
    if (mode !== "full") child.kill("SIGKILL");
    await exit;
    if (mode === "full") {
      assert.equal(messages.includes("dispatch"), cut !== 1);
      assert.equal((messages.at(-1) as { cursor: number }).cursor, cut - 1);
    }
    const app = await openApp(dir);
    t.after(() => app.close());
    const room = await app.execute({ op: "open" });
    assert(room.kind === "room");
    const query = { op: "feed", scope: room.scope, after: 0 };
    const page = await app.execute(query);
    assert(page.kind === "feed");
    assert.deepEqual(
      page.events.map((e) => e.type),
      expected,
    );
    assert.deepEqual(await app.execute(query), page);
    if (cut > 1) {
      const duplicate = await app.execute({
        op: "send",
        scope: room.scope,
        id: "first",
        expected: 0,
        text: "Ending",
      });
      assert.equal(duplicate.kind, "receipt");
      assert.deepEqual(await app.execute(query), page);
    }
  });
}
