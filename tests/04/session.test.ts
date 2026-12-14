import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { supervised } from "../../src/inference/session.ts";

test("04.1 supervised sends require approval, reserve once and hold unknown results across restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "approval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let sent = 0;
  const transport = {
    model: "test",
    async *stream() {
      sent++;
      yield { type: "delta" as const, text: "partial", sequence: 1 };
      throw Error("lost");
    },
  };
  const run = async (attempt: string, yes = true) => {
    const p = supervised(
      dir,
      transport,
      async (preview) => {
        assert(preview.includes("test"));
        assert(!preview.includes("\x1b"));
        return yes;
      },
      2,
    );
    for await (const part of p.stream({
      brief: "agent",
      text: "\x1b",
      attempt,
      signal: new AbortController().signal,
    }))
      assert.equal(part.type, "delta");
  };
  await assert.rejects(run("no", false));
  assert.equal(sent, 0);
  await assert.rejects(run("a"), /lost/);
  await assert.rejects(run("a"));
  await assert.rejects(run("b"));
  assert.equal(sent, 1);
});

test("04.4 a settled trial checks remaining slots before asking to transfer again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quota-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let approvals = 0;
  const p = supervised(
    dir,
    {
      model: "fixture",
      async *stream() {
        yield { type: "delta", sequence: 1, text: "Hello" };
        yield { type: "done", tokens: 6 };
      },
    },
    async () => {
      approvals++;
      return true;
    },
    1,
  );
  const send = async (attempt: string) => {
    for await (const part of p.stream({
      attempt,
      brief: "brief",
      text: "short",
      signal: new AbortController().signal,
    }))
      assert.ok(part.type === "done" || part.type === "delta");
  };
  await send("first");
  await assert.rejects(send("second"), /exhausted/);
  assert.equal(approvals, 1);
});

test("04.4 an empty hosted response cannot complete a writing task", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "empty-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = supervised(
    dir,
    {
      model: "fixture",
      async *stream() {
        yield { type: "done", tokens: 512 };
      },
    },
    async () => true,
    1,
  );
  await assert.rejects(async () => {
    for await (const part of p.stream({
      attempt: "empty",
      brief: "test",
      text: "hello",
      signal: new AbortController().signal,
    }))
      assert.fail(part.type);
  }, /No visible/);
});
