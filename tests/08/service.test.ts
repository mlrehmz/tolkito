import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openApp } from "../../src/app/index.ts";
import type { Provider } from "../../src/inference/index.ts";

async function room(t: TestContext, provider?: Provider) {
  const dir = await mkdtemp(join(tmpdir(), "shorts-"));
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
const lines = { hook: "Un café ?", body: "أهلاً بالعالم\nDeuxième ligne.", ending: "C’est tout !" };
const brief = {
  kind: "brief",
  limit: 16,
  brief: {
    format: "45 second Short",
    intent: "A coffee story",
    audience: "Cooks",
    constraints: "One scene",
  },
};
type Room = Awaited<ReturnType<typeof room>>;
async function create(r: Room) {
  await r.issue({ action: brief });
  await r.issue({ action: { kind: "resolve", text: "Start with coffee" } });
  const decision = (await r.feed()).findLast((e) => e.type === "resolve")?.event;
  assert.ok(decision);
  await r.issue({
    op: "script",
    action: { kind: "create", decision, lines, reason: "Opening decision" },
  });
  return decision;
}
test("08.1 create from a decision, edit and reopen with immutable provenance", async (t) => {
  const r = await room(t);
  const decision = await create(r);
  await r.issue({
    op: "script",
    action: {
      kind: "edit",
      base: 1,
      section: "hook",
      text: "  Café noir ?\n",
      reason: "Keep the pause",
    },
  });
  await r.restart();
  const history = (await r.feed()).findLast((e) => e.script)?.script?.history;
  assert.equal(history?.[0]?.source, decision);
  assert.deepEqual(history?.[1]?.lines, { ...lines, hook: "  Café noir ?\n" });
});
test("08.2 Writer and Editor receive the actual pinned draft as quoted text", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await create(r);
  await r.issue({ op: "send", text: "Suggest a hook", recipients: ["Writer"] });
  const events = await r.until("completed");
  assert.equal(events.findLast((e) => e.generation)?.generation?.scriptBase, 1);
  assert.ok(inputs[0]?.includes(lines.hook));
});
async function attempt(r: Room, action: object) {
  return r.execute({
    op: "script",
    action,
    scope: r.scope,
    id: crypto.randomUUID(),
    expected: (await r.feed()).length,
  });
}
test("08.2 attribution comes from the completed turn and cannot be rebased by the client", async (t) => {
  const r = await room(t, scripted([]));
  await create(r);
  await r.issue({ op: "send", recipients: ["Editor"], text: "Suggest one ending" });
  const source = (await r.until("completed")).findLast((e) => e.type === "completed")?.event;
  await r.issue({
    op: "script",
    action: { kind: "edit", base: 1, section: "hook", text: "Changed", reason: "New opening" },
  });
  const proposal = { kind: "propose", section: "ending", source, reason: "Tighter close" };
  assert.equal((await attempt(r, { ...proposal, base: 2 })).kind, "error");
  await r.issue({ op: "script", action: { ...proposal, base: 1 } });
  const item = (await r.feed()).findLast((e) => e.script)?.script?.proposals[0];
  assert.equal(item?.author, "Editor");
  assert.equal(item?.text, "Proposal 1");
});
test("08.1 room decisions cannot be fabricated or reused after a new brief", async (t) => {
  const r = await room(t);
  await r.issue({ action: brief });
  await r.issue({ action: { kind: "resolve", text: "Earlier" } });
  const decision = (await r.feed()).findLast((e) => e.type === "resolve")?.event;
  await r.issue({ action: brief });
  for (const id of [decision, "bogus"]) {
    assert.deepEqual(await attempt(r, { kind: "create", decision: id, lines, reason: "wrong" }), {
      kind: "error",
      code: "conflict",
    });
  }
});
test("08.3 removing memory retires the dependent proposal after restart", async (t) => {
  const r = await room(t, scripted([]));
  await create(r);
  await r.issue({
    op: "memory",
    action: {
      kind: "save",
      source: "instruction",
      section: "all",
      id: "tone",
      text: "Formal",
      links: [],
    },
  });
  await r.issue({ op: "send", text: "Write an opening", recipients: ["Writer"] });
  const source = (await r.until("completed")).findLast((e) => e.type === "completed")?.event;
  await r.issue({
    op: "script",
    action: { kind: "propose", source, section: "hook", base: 1, reason: "contrast" },
  });
  await r.issue({ op: "memory", action: { kind: "remove", id: "tone", confirm: true } });
  await r.restart();
  const script = (await r.feed()).findLast((e) => e.script)?.script;
  assert.ok(script);
  assert.doesNotMatch(JSON.stringify(script), /Proposal 1/);
  assert.deepEqual(script.history[0]?.lines, lines);
});
test("08.5 debate to approved bilingual export survives duplicate approval, later editing, restart and recovery", async (t) => {
  const r = await room(t, scripted([]));
  await r.issue({ action: brief });
  async function accept() {
    const id = (await r.feed()).findLast((e) => e.direction)?.direction?.pending?.id;
    assert.ok(id);
    await r.issue({ action: { kind: "accept", id } });
  }
  await accept();
  await r.until("completed", 2);
  await accept();
  await r.until("completed", 6);
  await accept();
  const decision = (await r.feed()).findLast((e) => e.direction)?.event;
  await r.issue({
    op: "script",
    action: { kind: "create", decision, lines, reason: "Private production note" },
  });
  const request = { op: "export", scope: r.scope, revision: 1 };
  assert.equal((await r.execute(request)).kind, "error");
  const saved = await r.issue({ op: "script", action: { kind: "approve", base: 1 } });
  assert.equal((await r.execute(saved.command)).kind, "receipt");
  await r.issue({
    op: "script",
    action: {
      kind: "edit",
      base: 1,
      section: "ending",
      text: "hidden draft",
      reason: "alternative",
    },
  });
  assert.equal((await r.execute({ ...request, revision: 2 })).kind, "error");
  await r.restart();
  const expected = {
    kind: "export",
    revision: 1,
    text: [lines.hook, lines.body, lines.ending].join("\n"),
  };
  assert.deepEqual(await r.execute(request), expected);
  const destination = join(r.dir, "backup");
  assert.equal((await r.execute({ op: "backup", destination })).kind, "backup");
  const copy = await openApp(destination);
  try {
    assert.deepEqual(await copy.execute(request), expected);
  } finally {
    await copy.close();
  }
});
test("08.2 pre-script room prose cannot be attributed to an unseen revision", async (t) => {
  const r = await room(t, scripted([]));
  await r.issue({ op: "send", text: "Opening", recipients: ["Writer"] });
  const source = (await r.until("completed")).findLast((e) => e.type === "completed")?.event;
  await create(r);
  assert.equal(
    (
      await attempt(r, {
        kind: "propose",
        source,
        section: "hook",
        base: 1,
        reason: "fabricated base",
      })
    ).kind,
    "error",
  );
});
test("08.3 slow local streaming preserves a complete 140-batch draft for review", async (t) => {
  const r = await room(t, {
    model: "slow",
    local: true,
    async *stream() {
      for (let i = 1; i <= 140; i++) {
        yield { type: "delta", sequence: i, text: "a" };
        await delay(65);
      }
      yield { type: "done", tokens: 140 };
    },
  });
  await create(r);
  await r.issue({ op: "send", text: "Write a hook", recipients: ["Writer"] });
  for (let i = 0; i < 100; i++) {
    if ((await r.feed()).some((e) => e.type === "completed")) break;
    await delay(200);
  }
  const events = await r.feed();
  const source = events.findLast((e) => e.type === "completed")?.event;
  assert.ok(events.filter((e) => e.type === "batch").length > 128);
  assert.equal(
    (
      await attempt(r, {
        kind: "propose",
        base: 1,
        section: "hook",
        source,
        reason: "Review all batches",
      })
    ).kind,
    "receipt",
  );
});

test("08.1 drafting with a provider after approval preserves the decision used to create a script", async (t) => {
  const r = await room(t, scripted([]));
  await r.issue({ action: brief });
  await r.issue({ action: { kind: "resolve", text: "Start with coffee" } });
  const decision = (await r.feed()).findLast((e) => e.direction?.status === "Decided");
  assert.ok(decision);
  await r.issue({ op: "send", text: "Draft the approved coffee scene." });
  await r.until("completed");
  await r.issue({
    op: "script",
    action: { kind: "create", decision: decision.event, lines, reason: "Use the resulting draft" },
  });
  assert.equal(
    (await r.feed()).findLast((e) => e.script)?.script?.history[0]?.source,
    decision.event,
  );
});
