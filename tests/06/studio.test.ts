import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
const brief = {
  format: "Short",
  intent: "A surprising ending",
  audience: "Gardeners",
  constraints: "30 seconds",
};
const start = { kind: "brief", brief, limit: 10 };
test("06.1 creator supplies a brief and reviews the bounded template", async (t) => {
  const s = await room(t);
  await s.issue({ action: start });
});
type Room = Awaited<ReturnType<typeof room>>;
async function view(s: Room) {
  const current = (await s.feed()).findLast((e) => e.direction)?.direction;
  assert(current);
  return current;
}
async function vote(s: Room, kind = "accept") {
  const pending = (await view(s)).pending;
  assert(pending);
  await s.issue({ action: { kind, id: pending.id } });
}
function script(calls: string[]): Provider {
  return {
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      yield { type: "delta", text: "Take " + calls.length, sequence: 1 };
      yield { type: "done", tokens: 2 };
    },
  };
}
test("06.1 accepting the revised brief starts only the independent proposals", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await s.issue({ action: { ...start, brief: { ...brief, intent: "Surprise" } } });
  assert.equal((await view(s)).revision, 2);
  await vote(s);
  await s.until("completed", 2);
  assert.equal((await view(s)).pending?.label, "Choose direction");
  assert.equal(calls.length, 2);
});
test("06.3 independent proposals share creator instructions but exclude saved original notes", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({
    op: "memory",
    action: {
      kind: "save",
      id: "private-memory",
      source: "original",
      section: "all",
      text: "PRIVATE_MEMORY_MARKER glacier blue",
      links: [],
    },
  });
  await s.issue({
    op: "memory",
    action: {
      kind: "save",
      id: "creator-direction",
      source: "instruction",
      section: "all",
      text: "COMMON_DIRECTION_MARKER preserve the final line",
      links: [],
    },
  });
  await s.issue({ action: start });
  await vote(s);
  await s.until("completed", 2);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((input) => !input.includes("PRIVATE_MEMORY_MARKER")));
  assert.ok(calls.every((input) => input.includes("COMMON_DIRECTION_MARKER")));
});
test("06.2 invalid plan plus two repairs stops until manual fallback", async (t) => {
  const s = await room(t);
  await s.issue({ action: start });
  const action = { kind: "plan", plan: [], reason: "Shorten" };
  for (let i = 0; i < 3; i++) await s.issue({ action });
  assert.match((await view(s)).status, /manual assignment/);
  await s.restart();
  assert.deepEqual(
    await s.execute({
      op: "direct",
      id: "extra",
      expected: (await s.feed()).length,
      scope: s.scope,
      action,
    }),
    { kind: "error", code: "conflict" },
  );
  await s.issue({ action: { kind: "template" } });
  assert.equal((await view(s)).pending?.label, "Confirm brief");
});
test("06.3 reveal permits targeted debate, retains dissent and stops for approval", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await vote(s);
  await s.until("completed", 2);
  assert(!calls[1]?.includes("Take 1"));
  assert.match(calls[1] ?? "", /Recipient: Critic[\s\S]*A surprising ending/);
  assert.match(calls[1] ?? "", /Independent stage/);
  await vote(s);
  await s.until("completed", 6);
  assert.match(calls[2] ?? "", /Writer · writer \(direct prerequisite\)\nTake 1/);
  assert.match(calls[2] ?? "", /Critic · critic \(direct prerequisite\)\nTake 2/);
  assert.match(calls[3] ?? "", /Writer · writer \(supporting background\)\nTake 1/);
  assert.match(calls[3] ?? "", /Critic · objection \(direct prerequisite\)\nTake 3/);
  assert.match(calls[4] ?? "", /Writer · defense \(direct prerequisite\)\nTake 4/);
  assert.doesNotMatch(calls[5] ?? "", /Critic · followup/);
  assert.match(calls[5] ?? "", /Take 5/);
  const events = await s.feed();
  const objection = events.find((event) => event.generation?.trigger === "objection");
  const prerequisites = events.filter((event) => event.type === "completed").slice(0, 2);
  assert.deepEqual(
    objection?.generation?.sources?.slice(0, -1),
    prerequisites.map(({ event }) => event),
  );
  const v = await view(s);
  assert.equal(v.used, 6);
  assert.match(v.pending?.preview ?? "", /Take 3.*Take 6/s);
  await vote(s);
  assert.equal((await view(s)).status, "Decided");
});
test("06.3 material issue adds one last critique before Director rationale", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await vote(s);
  await s.until("completed", 2);
  await s.issue({ action: { kind: "issue", text: "Unreliable source" } });
  await vote(s);
  await s.until("completed", 7);
  assert.match(calls[5] ?? "", /Unreliable source/);
  assert.equal((await view(s)).used, 7);
});

test("an approved stage can consult a teammate and receives the actual reply before it continues", async (t) => {
  const calls: string[] = [];
  const s = await room(t, {
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      const answer =
        calls.length === 3
          ? "The opening needs a clearer benefit. Consult Editor: Can you suggest a clearer opening?"
          : calls.length === 4
            ? "Start with the walking reminder.\nConsult Writer: Run a second review."
            : `Take ${calls.length}`;
      yield { type: "delta", text: answer, sequence: 1 };
      yield { type: "done", tokens: 2 };
    },
  });
  await s.issue({ action: start });
  await vote(s);
  await s.until("completed", 2);
  await vote(s);
  const events = await s.until("completed", 8);
  assert.match(calls[3] ?? "", /Critic[\s\S]*Can you suggest a clearer opening\?/);
  assert.match(calls[4] ?? "", /Editor[\s\S]*Start with the walking reminder/);
  assert.match(calls[4] ?? "", /Do not request another consultation/);
  assert.match(calls[5] ?? "", /Take 5/);
  assert.match(
    calls[5] ?? "",
    /Editor · consultation for objection[\s\S]*Start with the walking reminder/,
  );
  const editor = events.find((event) => event.role === "Editor" && event.type === "completed");
  const defense = events.find((event) => event.generation?.trigger === "defense");
  assert.ok(editor && defense?.generation?.sources?.includes(editor.event));
  assert.ok(
    events.some(
      (event) =>
        event.type === "queued" && event.trigger === "peer consultation" && event.role === "Editor",
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event.type === "queued" && event.trigger === "peer reply" && event.role === "Critic",
    ),
  );
  assert.equal((await view(s)).used, 8);
  assert.equal(
    events.filter((event) => event.type === "queued" && event.trigger === "peer consultation")
      .length,
    1,
  );
});

test("a peer request cannot consume the budget needed to finish the approved plan", async (t) => {
  const calls: string[] = [];
  const s = await room(t, {
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      const attempt = calls.length;
      const suffix = attempt <= 3 ? "\nConsult Editor: Please review this." : "";
      yield { type: "delta", sequence: 1, text: `Contribution ${attempt}${suffix}` };
      yield { type: "done", tokens: 2 };
    },
  });
  await s.issue({ action: { ...start, limit: 6 } });
  await vote(s);
  await s.until("completed", 2);
  await vote(s);
  const events = await s.until("completed", 6);
  assert.equal(events.filter((event) => event.trigger === "peer consultation").length, 0);
  assert.equal(calls.length, 6);
  assert.equal((await view(s)).pending?.label, "Approve decision");
});
test("06.4 budget survives template fallback and refuses further dispatch", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: { ...start, limit: 1 } });
  await vote(s);
  await s.until("completed");
  assert.match((await view(s)).status, /Budget/);
  await s.issue({ action: { kind: "template" } });
  await vote(s);
  assert.equal((await view(s)).used, 1);
  assert.equal(calls.length, 1);
});
test("06.4 one open invitation per issue and role, creator priority with fair progress", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await s.issue({ op: "pauseRoom" });
  await vote(s);
  for (const trigger of ["subscription", "volunteer", "challenge", "coaching", "specialist"]) {
    const action = { kind: "invite", role: "Editor", trigger, text: "Investigate " + trigger };
    await s.issue({ action });
    await s.issue({ action });
  }
  for (const text of ["one", "two", "three"]) await s.issue({ op: "send", text });
  await s.issue({ op: "resumeRoom" });
  const history = await s.until("completed", 10);
  assert.deepEqual(calls.slice(0, 2), ["one", "two"]);
  assert.match(calls[2] ?? "", /Independent concept/);
  assert.equal(calls.length, 10);
  assert.equal(history.filter((e) => e.trigger === "specialist" && e.type === "queued").length, 1);
});
test("06.4 similar text warns, exact repetition by the same speaker stops", async (t) => {
  let i = 0;
  const s = await room(t, {
    model: "fixture",
    async *stream() {
      yield {
        type: "delta",
        sequence: 1,
        text: ["Keep the opening.", "Cut it.", "Cut it!", "Keep the opening."][i++] ?? "End",
      };
      yield { type: "done", tokens: 2 };
    },
  });
  await s.issue({ action: start });
  await vote(s);
  await s.until("completed", 2);
  await vote(s);
  const history = await s.until("completed", 4);
  assert(history.some((e) => e.type === "similarity"));
  assert.match((await view(s)).status, /repetition/);
  assert.equal(i, 4);
});
test("06.5 scope is mandatory, switching to supervised asks before each stage", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  const stale = (await view(s)).pending?.id;
  for (const mode of ["autonomous", "collaborative", "supervised"]) {
    await s.issue({ action: { kind: "mode", mode } });
    assert.equal((await view(s)).pending?.label, "Confirm brief");
  }
  assert.deepEqual(
    await s.execute({
      op: "direct",
      id: "old",
      scope: s.scope,
      expected: (await s.feed()).length,
      action: { kind: "accept", id: stale },
    }),
    { kind: "error", code: "conflict" },
  );
  await vote(s);
  assert.equal((await view(s)).pending?.label, "Approve writer");
  await vote(s);
  await s.until("completed");
  assert.equal((await view(s)).pending?.label, "Approve critic");
  await vote(s, "discuss");
  assert.equal((await view(s)).status, "Discussion requested");
  await s.issue({ action: { kind: "mode", mode: "autonomous" } });
  await s.until("completed", 6);
  assert.equal((await view(s)).status, "Decided");
});
test("06.3 replacing a live brief aborts only studio work and refuses late output", async (t) => {
  let signal: AbortSignal | undefined;
  const s = await room(t, {
    model: "fixture",
    async *stream(input) {
      signal = input.signal;
      if (!signal.aborted)
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
      yield { type: "delta", sequence: 1, text: "obsolete" };
      yield { type: "done", tokens: 1 };
    },
  });
  await s.issue({ action: start });
  await vote(s);
  await s.until("running");
  await s.issue({ action: { ...start, brief: { ...brief, format: "Vertical" } } });
  assert(signal?.aborted);
  const history = await s.until("stale");
  assert(!history.some((e) => e.text === "obsolete"));
  assert.equal((await view(s)).used, 1);
});
test("06.5 restart holds uncertain work across mode changes and manual resolution", async (t) => {
  let calls = 0;
  const s = await room(t, {
    model: "fixture",
    async *stream() {
      calls++;
      yield { type: "delta", sequence: 1, text: "partial" };
      throw Error("lost");
    },
  });
  await s.issue({ action: start });
  await vote(s);
  const task = (await s.until("uncertain")).find((e) => e.type === "uncertain")?.task;
  await s.restart();
  await s.issue({ action: { kind: "mode", mode: "autonomous" } });
  await s.issue({ action: { kind: "resolve", text: "Keep both views" } });
  await s.issue({ op: "confirm", task });
  assert.equal((await view(s)).status, "Decided");
  assert.equal(calls, 1);
  assert((await s.feed()).some((e) => e.type === "stale"));
});
test("06.5 rejection revokes the exact vote and no mode change resumes it", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await vote(s, "reject");
  await s.issue({ action: { kind: "mode", mode: "autonomous" } });
  assert.match((await view(s)).status, /Rejected/);
  assert.equal(calls.length, 0);
});
test("06.2 changing one proposal retains its independent peer across restart", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await vote(s);
  await s.until("completed", 2);
  const { plan } = await view(s);
  const writer = plan.find((step) => step.id === "writer");
  assert(writer);
  writer.deliverable = "Create a rhyme";
  await s.issue({ action: { kind: "plan", plan, reason: "Use rhyme" } });
  await s.restart();
  await vote(s);
  await s.until("completed", 3);
  assert.equal((await view(s)).pending?.label, "Choose direction");
  assert.match(calls[2] ?? "", /Create a rhyme/);
  assert(!calls[2]?.includes("Take 2"));
  assert.equal(calls.length, 3);
});
test("06.4 a stopped one-attempt stage cannot silently exceed its plan limit", async (t) => {
  const s = await room(t, {
    model: "fixture",
    async *stream({ signal }) {
      if (!signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      yield { type: "done", tokens: 1 };
    },
  });
  await s.issue({ action: start });
  await vote(s);
  const task = (await s.until("running")).find((e) => e.type === "running")?.task;
  await s.issue({ op: "stop", task });
  await s.until("interrupted");
  const result = await s.execute({
    op: "resume",
    task,
    scope: s.scope,
    id: "retry",
    expected: (await s.feed()).length,
  });
  assert.deepEqual(result, { kind: "error", code: "conflict" });
});
test("06.5 resuming a held stage observes the latest supervision requirement", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await s.issue({ op: "pauseRoom" });
  await vote(s);
  await s.restart();
  const task = (await s.until("held")).find((e) => e.type === "held")?.task;
  await s.issue({ action: { kind: "mode", mode: "supervised" } });
  await s.issue({ op: "resume", task });
  assert.equal((await view(s)).pending?.label, "Approve writer");
  assert.equal(calls.length, 0);
});
test("06.4 direct assignment also respects the studio hard stop", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: { ...start, limit: 1 } });
  await s.issue({ op: "send", text: "@Editor Help" });
  await s.until("completed");
  assert.equal((await view(s)).used, 1);
  assert.deepEqual(
    await s.execute({
      op: "send",
      id: "extra",
      scope: s.scope,
      expected: (await s.feed()).length,
      text: "Again",
    }),
    { kind: "error", code: "unavailable" },
  );
});
test("06.2 Director invalid proposal stops after two bounded repairs", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await s.issue({ action: { kind: "propose" } });
  assert.equal((await view(s)).pending?.label, "Approve planning");
  await vote(s);
  const history = await s.until("completed", 3);
  assert.match((await view(s)).status, /Repairs exhausted/);
  assert.equal((await view(s)).used, 3);
  assert.deepEqual(
    history.filter((e) => e.type === "running").map((e) => e.role),
    ["Director", "Director", "Director"],
  );
  await s.issue({ action: { kind: "resolve", text: "Use my treatment" } });
  assert.equal(calls.length, 3);
});
test("06.2 a validated Director repair still awaits exact brief approval", async (t) => {
  let plan: unknown;
  let calls = 0;
  const s = await room(t, {
    model: "fixture",
    async *stream() {
      yield { type: "delta", sequence: 1, text: ++calls === 1 ? "{}" : JSON.stringify(plan) };
      yield { type: "done", tokens: 1 };
    },
  });
  await s.issue({ action: start });
  plan = (await view(s)).plan;
  await s.issue({ action: { kind: "propose" } });
  await s.issue({ action: { kind: "mode", mode: "autonomous" } });
  await vote(s);
  await s.until("completed", 2);
  assert.equal((await view(s)).pending?.gate, "brief");
  assert.equal(calls, 2);
});
test("06.4 a stage subscription fires once and a challenge cites the selected peer", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ action: start });
  await vote(s);
  await s.until("completed", 2);
  const subscribe = { kind: "subscribe", role: "Editor", stage: "revision" };
  await s.issue({ action: subscribe });
  await s.issue({ action: subscribe });
  await s.issue({
    action: {
      kind: "respond",
      role: "Critic",
      stage: "writer",
      trigger: "challenge",
      text: "Check the premise",
    },
  });
  await s.until("completed", 3);
  assert.match(calls[2] ?? "", /Take 1/);
  assert(!calls[2]?.includes("Take 2"));
  await vote(s);
  const history = await s.until("completed", 8);
  assert.equal(
    history.filter((e) => e.type === "queued" && e.trigger === "subscription").length,
    1,
  );
  assert.match(calls[6] ?? "", /Take 6/);
});
test("06.4 a volunteered investigation is offered only after reveal and needs creator confirmation", async (t) => {
  const calls: string[] = [];
  const s = await room(t, {
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      yield {
        type: "delta",
        sequence: 1,
        text:
          calls.length === 1
            ? "Try rhyme.\nVolunteer: Verify the meter"
            : "Alternative " + calls.length,
      };
      yield { type: "done", tokens: 1 };
    },
  });
  await s.issue({ action: start });
  await vote(s);
  const history = await s.until("completed", 2);
  assert(!history.find((e) => e.direction?.used === 1 && e.direction?.offers?.length));
  const offer = (await view(s)).offers?.[0];
  assert.equal(offer?.text, "Verify the meter");
  assert.equal(calls.length, 2);
  await s.issue({ action: { kind: "respond", trigger: "volunteer", ...offer } });
  await s.until("completed", 3);
  assert.match(calls[2] ?? "", /Verify the meter/);
  assert.equal((await view(s)).offers?.length, 0);
});

test("Director delegation and progress answers report recorded work without dispatching a model", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({
    op: "send",
    text: "@Director Do I need to prompt each agent one by one?",
  });
  let events = await s.until("completed");
  assert.match(
    events.findLast((event) => event.type === "batch")?.text ?? "",
    /No team plan is running/,
  );
  assert.deepEqual(calls, []);
  await s.issue({ action: start });
  await vote(s);
  await s.until("completed", 3);
  await s.issue({
    op: "send",
    text: "@Director I can't see the progress. What are you doing right now?",
  });
  events = await s.until("completed", 4);
  const progress = events.findLast((event) => event.type === "batch")?.text ?? "";
  assert.match(progress, /Choose direction/);
  assert.match(progress, /Writer/);
  assert.match(progress, /Critic/);
  await s.issue({ op: "send", text: "ok", recipients: ["Director"] });
  events = await s.until("completed", 5);
  assert.match(events.findLast((event) => event.type === "batch")?.text ?? "", /Choose direction/);
  assert.equal(calls.length, 2);
});

test("Meadowbox follow-up keeps the original brief and status checks do not invent assignments", async (t) => {
  const calls: string[] = [];
  const s = await room(t, {
    model: "fixture",
    async *stream({ text }) {
      calls.push(text);
      yield { type: "delta", sequence: 1, text: "When the basil is ready and" };
      yield { type: "done", tokens: 512, truncated: true };
    },
  });
  await s.issue({
    op: "send",
    text: "@Interviewer Write a Meadowbox Reel. End with Grow herbs. Share seeds.",
  });
  const events = await s.until("interrupted");
  assert.equal(events.at(-1)?.trigger, "output limit");
  assert.doesNotMatch(calls[0] ?? "", /Give the creator a concrete next step/);
  const batch = events.find((event) => event.type === "batch");
  assert.ok(batch);
  await s.issue({ op: "send", replyTo: batch.event, text: "and what ?" });
  await s.until("interrupted", 2);
  assert.match(calls[1] ?? "", /Meadowbox Reel/);
  assert.match(calls[1] ?? "", /When the basil is ready and/);
  for (const text of ["@Critic are you working right now ?", "@Writer what is going on?"]) {
    await s.issue({ op: "send", text });
  }
  assert.equal(calls.length, 2);
  const history = await s.feed();
  assert.deepEqual(
    history.filter((event) => event.type === "completed").map((event) => event.role),
    ["Critic", "Writer"],
  );
});

test("creative directions about progress still reach the writer", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({
    op: "send",
    text: "@Writer Write a scene where we show the progress of a runner.",
  });
  await s.until("completed");
  assert.equal(calls.length, 1);
  assert.match(calls[0] ?? "", /progress of a runner/);
});

test("acknowledging another role does not replay the Director's status", async (t) => {
  const calls: string[] = [];
  const s = await room(t, script(calls));
  await s.issue({ op: "send", text: "@Director what's going on?" });
  await s.until("completed");
  assert.equal(calls.length, 0);
  await s.issue({ op: "send", text: "ok", recipients: ["Editor"] });
  await s.until("completed", 2);
  assert.equal(calls.length, 1);
});

test("06.2 Director selects a team graph and the app routes a typed peer request and its evidence", async (t) => {
  const calls: string[] = [];
  const graph = [
    {
      id: "intent",
      owner: "Interviewer",
      needs: [],
      deliverable: "Clarify audience",
      criteria: "Keep one audience",
    },
    {
      id: "pitch",
      owner: "Writer",
      needs: [],
      deliverable: "Draft an idea",
      criteria: "Independent concept",
    },
    {
      id: "audit",
      owner: "Critic",
      needs: [],
      deliverable: "Identify a risk",
      criteria: "Independent assessment",
    },
    {
      id: "review",
      owner: "Critic",
      needs: ["pitch", "audit"],
      deliverable: "Review the pitch",
      criteria: "Offer one remedy",
      consult: ["Editor", "Interviewer"],
    },
    {
      id: "script",
      owner: "Writer",
      needs: ["intent", "review"],
      deliverable: "Revise the script",
      criteria: "Use the approved brief",
    },
    {
      id: "choice",
      owner: "Director",
      needs: ["script"],
      deliverable: "Decide direction",
      criteria: "Retain an open issue",
    },
  ];
  const s = await room(t, {
    model: "fixture",
    peerTools: true,
    async *stream({ text, peerTool }) {
      calls.push(text);
      if (peerTool?.required) {
        assert.deepEqual(peerTool.roles, ["Editor", "Interviewer"]);
        yield {
          type: "done",
          tokens: 8,
          peerAction: { role: "Editor", question: "How do we show the remedy?" },
        };
        return;
      }
      const reply =
        calls.length === 1
          ? JSON.stringify(graph.map((step) => ({ ...step, tools: [], limit: 1 })))
          : text.includes("Consultation from Critic")
            ? "Show the lantern at the cut."
            : text.includes("Continue stage: review")
              ? "Use Editor’s proposed cut."
              : "Contribution " + calls.length;
      yield { type: "delta", text: reply, sequence: 1 };
      yield { type: "done", tokens: 8 };
    },
  });
  await s.issue({ action: start });
  await s.issue({ action: { kind: "team" } });
  await vote(s);
  await s.until("completed");
  assert.equal(
    (await view(s)).pending?.label,
    "Review team plan",
    JSON.stringify({ state: await view(s), calls }),
  );
  assert.equal((await view(s)).plan[0]?.owner, "Interviewer");
  await vote(s);
  const events = await s.until("completed", 9);
  assert.ok(
    events.some(
      (e) => e.trigger === "peer consultation" && e.peerFrom === "Critic" && e.role === "Editor",
    ),
  );
  const editor = events.find((e) => e.type === "completed" && e.role === "Editor");
  const writer = events.find((e) => e.generation?.trigger === "script");
  assert.ok(editor && writer?.generation?.sources?.includes(editor.event));
  assert.match(
    calls.find((text) => text.includes("Stage: script")) ?? "",
    /Editor · consultation[\s\S]*Show the lantern at the cut/,
  );
  assert.doesNotMatch(calls.find((text) => text.includes("Stage: audit")) ?? "", /Contribution 3/);
  assert.equal((await view(s)).pending?.gate, "final");
});
