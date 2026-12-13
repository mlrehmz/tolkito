import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openApp } from "../../src/app/index.ts";
import type { Provider } from "../../src/inference/index.ts";

async function room(t: TestContext, provider?: Provider) {
  const dir = await mkdtemp(join(tmpdir(), "study-"));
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
    while (p.events.length < p.cursor) {
      const more = await app.execute({ op: "feed", scope, after: p.events.length });
      assert(more.kind === "feed");
      p.events.push(...more.events);
      p.cursor = more.cursor;
    }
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
      op: "direct",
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
    dir,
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
function scripted(inputs: string[]): Provider {
  return {
    model: "scripted",
    local: true,
    async *stream({ text }) {
      inputs.push(text);
      yield { type: "delta", sequence: 1, text: `Proposal ${inputs.length}` };
      yield { type: "done", tokens: 5 };
    },
  };
}
type Room = Awaited<ReturnType<typeof room>>;
async function inspect(r: Room) {
  const result = await r.execute({ op: "experiments", scope: r.scope });
  assert(result.kind === "experiments");
  return result.view;
}
async function observe(r: Room) {
  await r.issue({ op: "send", text: "Open with a moment", recipients: ["Writer"] });
  const source = (await r.until("completed")).findLast((e) => e.type === "completed")?.event;
  assert.ok(source);
  await r.issue({ op: "evolve", action: { kind: "observe", source, tactic: "SCENE_ONLY" } });
  return source;
}
test("09.1 observations survive restart without becoming rules", async (t) => {
  const r = await room(t, scripted([]));
  await observe(r);
  await r.restart();
  assert.equal((await inspect(r)).observations[0]?.tactic, "SCENE_ONLY");
  await r.issue({ op: "send", text: "Ask a question" });
  assert.doesNotMatch(JSON.stringify(await r.until("completed", 2)), /SCENE_ONLY/);
});

import { f4 } from "../fixtures/behavior/f4.ts";

async function proposal(r: Room) {
  const source = await observe(r);
  const event = await r.issue({
    op: "evolve",
    action: {
      ...f4.proposal,
      evidence: [source],
      before: "",
      author: source,
      plan: { ...f4.proposal.plan, model: "scripted" },
    },
  });
  return event.event;
}
test("09.2 pinned study requires explicit authorization and separate execution", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  const id = await proposal(r);
  assert.equal((await inspect(r)).studies[0]?.status, "proposed");
  const run = {
    op: "evolve",
    scope: r.scope,
    id: "unapproved",
    expected: (await r.feed()).length,
    action: { kind: "run", id },
  };
  assert.equal((await r.execute(run)).kind, "error");
  await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
  assert.equal((await inspect(r)).studies[0]?.status, "authorized");
  assert.equal(inputs.length, 1);
});
test("09.4 run seals both outputs and leaves room and stable guidance untouched", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  const id = await proposal(r);
  await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
  await r.issue({ op: "evolve", action: { kind: "run", id } });
  for (let i = 0; i < 60 && (await inspect(r)).studies[0]?.status === "running"; i++)
    await delay(15);
  assert.deepEqual(
    inputs.slice(1),
    f4.proposal.plan.inputs.flatMap((input) => [input, input]),
  );
  const view = await inspect(r);
  assert.equal(view.studies[0]?.status, "sealed");
  assert.doesNotMatch(JSON.stringify([view, await r.feed()]), /Proposal [2-5]/);
  await r.restart();
  assert.deepEqual((await inspect(r)).stable, view.stable);
  await r.issue({ op: "evolve", action: { kind: "dispose", id } });
  assert.equal((await inspect(r)).studies[0]?.status, "disposed");
});
test("09.5 withdrawing source material removes observations and experiment derivatives", async (t) => {
  const r = await room(t, scripted([]));
  await r.issue({
    op: "memory",
    action: {
      kind: "save",
      id: "x",
      source: "instruction",
      section: "all",
      text: "Temporary",
      links: [],
    },
  });
  await proposal(r);
  const source = (await inspect(r)).observations[0]?.source;
  assert.ok(source);
  await r.issue({ op: "memory", action: { kind: "remove", id: "x", confirm: true } });
  assert.equal(
    (
      await r.execute({
        op: "evolve",
        id: "withdrawn",
        scope: r.scope,
        expected: (await r.feed()).length,
        action: { kind: "observe", source, tactic: "old" },
      })
    ).kind,
    "error",
  );
  assert.doesNotMatch(JSON.stringify(await inspect(r)), /SCENE_ONLY|scene-first mystery opening/);
});
test("09.3 new proposal invalidates old consent and never runs on startup", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  const id = await proposal(r);
  await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
  const first = (await inspect(r)).studies[0];
  assert.ok(first);
  await r.issue({
    op: "evolve",
    action: { ...first.proposal, after: "Use a surprising setting." },
  });
  await r.restart();
  assert.equal((await inspect(r)).studies[0]?.status, "proposed");
  assert.equal(inputs.length, 1);
});
test("09.5 interrupted queued comparison cannot run after restart", async (t) => {
  const r = await room(t, scripted([]));
  const id = await proposal(r);
  await r.issue({ op: "pauseRoom" });
  await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
  await r.issue({ op: "evolve", action: { kind: "run", id } });
  await r.restart();
  assert.match((await inspect(r)).studies[0]?.reason ?? "", /Interrupted before dispatch/);
});
test("09.2 baseline is the exact production prompt used by the observed agent", async (t) => {
  const r = await room(t, scripted([]));
  await proposal(r);
  assert.equal(
    (await inspect(r)).studies[0]?.baseline.brief,
    (await r.feed()).find((e) => e.generation)?.generation?.brief,
  );
});
test("09.5 restart preserves in-flight comparison attempt and sealed partial", async (t) => {
  let observed!: () => void;
  const partial = new Promise<void>((resolve) => {
    observed = resolve;
  });
  let calls = 0;
  const r = await room(t, {
    model: "scripted",
    local: true,
    async *stream({ signal }) {
      calls++;
      yield { type: "delta", sequence: 1, text: calls === 1 ? "scene" : "PARTIAL_PRIVATE" };
      if (calls === 2) {
        observed();
        if (!signal.aborted)
          await new Promise((done) => signal.addEventListener("abort", done, { once: true }));
        return;
      }
      yield { type: "done", tokens: 4 };
    },
  });
  const id = await proposal(r);
  await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
  await r.issue({ op: "evolve", action: { kind: "run", id } });
  await partial;
  await r.restart();
  const study = (await inspect(r)).studies[0];
  assert.equal(study?.attempts, 1);
  assert.equal(study?.status, "failed");
  assert.doesNotMatch(JSON.stringify([await inspect(r), await r.feed()]), /PARTIAL_PRIVATE/);
  assert.equal(calls, 2);
});
