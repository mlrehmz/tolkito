import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openApp } from "../../src/app/index.ts";
import type { Provider } from "../../src/inference/index.ts";

async function room(t: TestContext, provider?: Provider) {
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
    async *stream({ text }) {
      inputs.push(text);
      yield { type: "delta", sequence: 1, text: "derived response" };
      yield { type: "done", tokens: 2 };
    },
  };
}
const save = (
  id: string,
  text: string,
  section = "all",
  source = "instruction",
  links: string[] = [],
) => ({ op: "memory", action: { kind: "save", id, text, section, source, links } });
test("07.1 scoped corrections reach the scripted adapter with exact revisions", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue(save("tone", "Formal script"));
  await r.issue(save("intro", "Make only the opening funny", "opening"));
  await r.issue({ op: "send", text: "Write the script" });
  const events = await r.until("completed");
  assert.match(inputs[0] ?? "", /Formal script/);
  assert.match(inputs[0] ?? "", /opening funny/);
  assert.deepEqual(
    events.find((e) => e.generation)?.generation?.evidence?.used.map((s) => s.revision),
    [1, 1],
  );
});
test("07.3 correcting a source removes stale summaries and exposed derivatives", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue(save("tone", "old tone"));
  await r.issue(save("story", "old overview", "all", "summary", ["tone"]));
  await r.issue({ op: "send", text: "story" });
  await r.until("completed");
  await r.issue(save("tone", "new tone"));
  await r.restart();
  assert.doesNotMatch(JSON.stringify(await r.feed()), /old tone|old overview|derived response/);
  await r.issue({ op: "send", text: "story" });
  await r.until("completed", 2);
  assert.match(inputs[1] ?? "", /new tone/);
});
test("07.3 recovery images cannot replay removed evidence or output", async (t) => {
  const r = await room(t, scripted([]));
  await r.issue(save("tone", "forgotten tone"));
  await r.issue({ op: "send", text: "story" });
  await r.until("completed");
  const destination = join(r.dir, "copy");
  assert.equal((await r.execute({ op: "backup", destination })).kind, "backup");
  await r.issue({ op: "memory", action: { kind: "remove", id: "tone", confirm: true } });
  const copy = await openApp(destination);
  try {
    const page = await copy.execute({ op: "feed", scope: r.scope, after: 0 });
    assert.equal(page.kind, "feed");
    assert.doesNotMatch(JSON.stringify(page), /forgotten tone|derived response/);
  } finally {
    await copy.close();
  }
});
test("07.4 approved reference requires unchanged bytes and local transport", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, { ...scripted(inputs), local: true });
  const dir = join(r.dir, "references");
  await mkdir(dir);
  const file = join(dir, "sample.txt");
  await writeFile(file, "Orchard notes");
  await r.issue(save("sample", "sample.txt", "all", "reference"));
  await r.issue({ op: "send", text: "Orchard" });
  const events = await r.until("completed");
  assert.match(inputs[0] ?? "", /Orchard notes/);
  assert.deepEqual(
    events.find((event) => event.generation)?.generation?.evidence?.used.map(({ id }) => id),
    ["sample"],
  );
  await writeFile(file, "Changed");
  await r.issue({ op: "send", text: "Orchard" });
  await r.until("blocked");
  assert.equal(inputs.length, 1);
});
test("07.4 an expired unused reference does not block a self-contained generation", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, { ...scripted(inputs), local: true });
  const dir = join(r.dir, "references");
  await mkdir(dir);
  const file = join(dir, "orchard.txt");
  await writeFile(file, "Orchard count at first frost");
  await r.issue(save("orchard", "orchard.txt", "all", "reference"));
  await writeFile(file, "Superseded Orchard count");
  await r.issue({ op: "send", text: "Write a monologue about a violinist" });
  const events = await r.until("completed");
  assert.match(inputs[0] ?? "", /violinist/);
  assert.doesNotMatch(inputs[0] ?? "", /Orchard/);
  assert.deepEqual(events.find((event) => event.generation)?.generation?.evidence?.used, []);
});
test("07.2 a short anaphoric follow-up carries same-role output and its evidence manifest", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue(
    save("coat", "The child hangs her yellow raincoat by the station door.", "all", "original"),
  );
  await r.issue({
    op: "memory",
    action: { kind: "settings", explore: false, optOut: false, followUp: true },
  });
  await r.issue({ op: "send", text: "Write about the raincoat at the station door" });
  const first = (await r.until("completed")).findLast((event) => event.type === "completed");
  assert.ok(first);
  await r.issue({ op: "send", text: "Make it more haunting" });
  const events = await r.until("completed", 2);
  assert.match(inputs[1] ?? "", /yellow raincoat/);
  assert.match(inputs[1] ?? "", /derived response/);
  const latest = events.findLast((event) => event.type === "running");
  assert.deepEqual(
    latest?.generation?.evidence?.used.map((source) => source.id),
    ["coat"],
  );
  await r.issue({ op: "send", text: "Make it more haunting", replyTo: first.event });
  const explicit = await r.until("completed", 3);
  assert.match(inputs[2] ?? "", /derived response/);
  assert.doesNotMatch(inputs[2] ?? "", /yellow raincoat|station door/);
  assert.deepEqual(
    explicit.findLast((event) => event.type === "running")?.generation?.evidence?.used,
    [],
  );
  await r.issue({
    op: "send",
    text: "Make it more haunting",
    replyTo: first.event,
    independent: true,
  });
  const independent = await r.until("completed", 4);
  assert.doesNotMatch(inputs[3] ?? "", /yellow raincoat|station door|derived response/);
  assert.deepEqual(
    independent.findLast((event) => event.type === "running")?.generation?.evidence?.used,
    [],
  );
});
test("07.2 an anaphoric mention cannot carry another role's completed output", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue(
    save("coat", "The child hangs her yellow raincoat by the station door.", "all", "original"),
  );
  await r.issue({
    op: "memory",
    action: { kind: "settings", explore: false, optOut: false, followUp: true },
  });
  await r.issue({ op: "send", text: "Write about the raincoat at the station door" });
  await r.until("completed");
  await r.issue({ op: "send", text: "@Editor make it shorter" });
  const events = await r.until("completed", 2);
  assert.doesNotMatch(inputs[1] ?? "", /derived response|yellow raincoat|station door/);
  assert.deepEqual(
    events.findLast((event) => event.type === "running")?.generation?.evidence?.used,
    [],
  );
});
test("07.2 short French and Arabic anaphora continue the same visible turn", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue(save("coat", "Le manteau jaune attend près de la porte.", "all", "original"));
  await r.issue({
    op: "memory",
    action: { kind: "settings", explore: false, optOut: false, followUp: true },
  });
  await r.issue({ op: "send", text: "Écris une scène sur le manteau jaune" });
  await r.until("completed");
  await r.issue({ op: "send", text: "Rends-le plus sombre" });
  await r.until("completed", 2);
  await r.issue({ op: "send", text: "اجعلها أقصر" });
  const events = await r.until("completed", 3);
  assert.match(inputs[1] ?? "", /Le manteau jaune|derived response/);
  assert.match(inputs[2] ?? "", /Le manteau jaune|derived response/);
  assert.deepEqual(
    events
      .findLast((event) => event.type === "running")
      ?.generation?.evidence?.used.map(({ id }) => id),
    ["coat"],
  );
});
test("07.2 a fresh standalone request does not carry room evidence history", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue(
    save("coat", "The child hangs her yellow raincoat by the station door.", "all", "original"),
  );
  await r.issue({
    op: "memory",
    action: { kind: "settings", explore: false, optOut: false, followUp: true },
  });
  await r.issue({ op: "send", text: "Write about the raincoat at the station door" });
  await r.until("completed");
  await r.issue({ op: "send", text: "Write a fresh scene about a lighthouse" });
  const events = await r.until("completed", 2);
  assert.doesNotMatch(inputs[1] ?? "", /yellow raincoat|station door/);
  assert.deepEqual(
    events.findLast((event) => event.type === "running")?.generation?.evidence?.used,
    [],
  );
});
test("07.5 taste keeps uncertainty and counterexamples until opt-out", async (t) => {
  const r = await room(t);
  await r.issue(save("sample", "Blue skies", "all", "original"));
  const a = save("blue", "Blue skies preferred", "all", "taste", ["sample"]);
  await r.issue({
    ...a,
    action: { ...a.action, uncertainty: "tentative", counterexample: "red skies" },
  });
  assert.match(JSON.stringify(await r.feed()), /red skies/);
  await r.issue({
    op: "memory",
    action: { kind: "settings", explore: false, optOut: true, followUp: false },
  });
  assert.doesNotMatch(JSON.stringify(await r.feed()), /red skies|Blue skies preferred/);
});
test("07.3 adding an unrelated source preserves completed evidence", async (t) => {
  const r = await room(t, scripted([]));
  await r.issue(save("tone", "formal"));
  await r.issue({ op: "send", text: "story" });
  await r.until("completed");
  await r.issue(save("orchard", "fruit", "all", "original"));
  assert.match(JSON.stringify(await r.feed()), /derived response/);
});
test("07.4 local-only restrictions survive a reply and provider switch", async (t) => {
  const inputs: string[] = [];
  const provider = { ...scripted(inputs), local: true };
  const r = await room(t, provider);
  await mkdir(join(r.dir, "references"));
  await writeFile(join(r.dir, "references", "private.txt"), "orchard");
  await r.issue(save("file", "private.txt", "all", "reference"));
  await r.issue({ op: "send", text: "orchard" });
  const replyTo = (await r.until("completed")).find((e) => e.type === "completed")?.event;
  provider.local = false;
  await r.issue({ op: "send", text: "expand", replyTo });
  for (let i = 0; i < 100; i++) {
    if (inputs.length > 1 || (await r.feed()).some((e) => e.type === "blocked")) break;
    await delay(10);
  }
  assert.equal(inputs.length, 1);
  assert.ok((await r.feed()).some((e) => e.type === "blocked"));
});
test("07.3 correction during a stream holds uncertain dispatch until confirmation", async (t) => {
  const r = await room(t, {
    model: "scripted",
    async *stream({ signal }) {
      yield { type: "delta", sequence: 1, text: "before correction" };
      if (!signal.aborted)
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      yield { type: "delta", sequence: 2, text: "forbidden late text" };
    },
  });
  await r.issue(save("tone", "formal"));
  await r.issue({ op: "send", text: "story" });
  await r.until("batch");
  await r.issue(save("tone", "funny"));
  await r.until("uncertain");
  const events = await r.feed();
  assert.ok(events.some((e) => e.type === "uncertain"));
  assert.doesNotMatch(JSON.stringify(events), /before correction|forbidden late text/);
});
test("07.3 paused stage compiles newly added instructions on resume", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue({ op: "pauseRoom" });
  await r.issue({
    action: {
      kind: "brief",
      brief: { format: "Short", intent: "Garden", audience: "Adults", constraints: "Brief" },
      limit: 8,
    },
  });
  const id = (await r.feed()).findLast((e) => e.direction)?.direction?.pending?.id;
  await r.issue({ action: { kind: "accept", id } });
  await r.issue(save("tone", "use formal phrasing"));
  await r.issue({ op: "resumeRoom" });
  await r.until("running");
  assert.match(inputs[0] ?? "", /formal phrasing/);
});
test("07.4 changed file during generation suppresses publication", async (t) => {
  let file = "";
  const r = await room(t, {
    local: true,
    model: "scripted",
    async *stream() {
      await writeFile(file, "altered");
      yield { type: "delta", sequence: 1, text: "obsolete" };
      yield { type: "done", tokens: 1 };
    },
  });
  await mkdir(join(r.dir, "references"));
  file = join(r.dir, "references", "private.txt");
  await writeFile(file, "orchard");
  await r.issue(save("file", "private.txt", "all", "reference"));
  await r.issue({ op: "send", text: "orchard" });
  for (let i = 0; i < 100; i++) {
    if ((await r.feed()).some((e) => ["stale", "completed"].includes(e.type))) break;
    await delay(10);
  }
  const events = await r.feed();
  assert.ok(events.some((e) => e.type === "stale"));
  assert.doesNotMatch(JSON.stringify(events), /obsolete/);
});

test("a team handoff keeps the immediately preceding creator brief with follow-up memory off", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  const brief = await r.issue({
    op: "send",
    text: "@Interviewer I want a social media ad for SeedShelf, a seed exchange.",
  });
  await r.until("completed");
  await r.issue({
    op: "send",
    text: "Please @Interviewer start working on that with your team members",
  });
  const events = await r.until("completed", 2);
  assert.match(inputs[0] ?? "", /deliver only the script/i);
  assert.match(inputs[1] ?? "", /social media ad for SeedShelf/);
  assert.match(inputs[1] ?? "", /start working on that with your team members/);
  assert.match(inputs[1] ?? "", /propose.*handoff/i);
  assert.equal(inputs.length, 2);
  assert.ok(
    events
      .findLast((event) => event.type === "running")
      ?.generation?.sources?.includes(brief.event),
  );
});

test("a handoff asks for clarification after the creator switches to another role", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue({ op: "send", text: "@Interviewer Let's write an ad for SeedShelf." });
  const original = (await r.until("completed")).findLast((event) => event.type === "completed");
  assert.ok(original);
  await r.issue({ op: "send", text: "@Writer Write a mystery short story." });
  await r.until("completed", 2);
  await r.issue({ op: "send", text: "@Interviewer Work on that with the team." });
  await r.until("completed", 3);
  assert.match(inputs[2] ?? "", /ask which brief/i);
  assert.doesNotMatch(inputs[2] ?? "", /SeedShelf|mystery short story/);
  await r.issue({ op: "send", text: "Work on that with the team.", replyTo: original.event });
  await r.until("completed", 4);
  assert.match(inputs[3] ?? "", /ad for SeedShelf/);
  assert.match(inputs[3] ?? "", /Quoted output from Interviewer/);
  assert.doesNotMatch(inputs[3] ?? "", /mystery short story/);
});

test("07.2 a status check cannot replace the draft in follow-up context", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  await r.issue({
    op: "memory",
    action: { kind: "settings", explore: false, optOut: false, followUp: true },
  });
  await r.issue({ op: "send", text: "Draft a quiet opening" });
  await r.until("completed");
  await r.issue({ op: "send", text: "Any progress?" });
  await r.until("completed", 2);
  await r.issue({ op: "send", text: "Make it shorter" });
  await r.until("completed", 3);
  assert.match(inputs[1] ?? "", /derived response/);
  assert.doesNotMatch(inputs[1] ?? "", /No team plan/);
});
