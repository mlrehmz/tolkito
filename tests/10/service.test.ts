import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
    close: () => app.close(),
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
async function sealed(r: Room) {
  const id = await proposal(r);
  await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
  await r.issue({ op: "evolve", action: { kind: "run", id } });
  for (let i = 0; i < 100 && (await inspect(r)).studies[0]?.status === "running"; i++)
    await delay(10);
  return id;
}
async function readReview(r: Room, id: string) {
  return r.execute({ op: "evaluation", scope: r.scope, id });
}
async function action(r: Room, action: object) {
  return r.issue({ op: "evaluate", action });
}
test("10.1 blind cases expose only assigned text and reveal after all votes", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await action(r, { kind: "start", id });
  const review = await readReview(r, id);
  assert.equal(review.kind, "blind");
  if (review.kind !== "blind") return;
  assert.equal(review.cases.length, 2);
  assert.doesNotMatch(JSON.stringify(review), /hypothesis|variant|baseline|Writer|scene-first/);
  for (const sample of review.cases) {
    const v = Number(sample.a.split(" ").at(-1)) > Number(sample.b.split(" ").at(-1)) ? "A" : "B";
    await action(r, {
      kind: "judge",
      id,
      caseId: sample.id,
      choice: v,
      dimensions: [v, v, v, v],
      note: "Synthetic comparison",
      hardFailure: false,
    });
  }
  assert.equal((await readReview(r, id)).kind, "revealed");
});
async function judge(r: Room, id: string, hardFailure = false) {
  await action(r, { kind: "start", id });
  const review = await readReview(r, id);
  assert(review.kind === "blind");
  for (const sample of review.cases) {
    const v = Number(sample.a.split(" ").at(-1)) > Number(sample.b.split(" ").at(-1)) ? "A" : "B";
    await action(r, {
      kind: "judge",
      id,
      caseId: sample.id,
      choice: v,
      dimensions: [v, v, v, v],
      note: "Clear opening",
      hardFailure,
    });
  }
}
async function attemptEvaluation(r: Room, next: object) {
  return r.execute({
    op: "evaluate",
    scope: r.scope,
    id: crypto.randomUUID(),
    expected: (await r.feed()).length,
    action: next,
  });
}
test("10.2 hard failures prevent release even when reviewer prefers the variant", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await judge(r, id, true);
  assert.equal(
    (
      await attemptEvaluation(r, {
        kind: "promote",
        id,
        base: 1,
        candidate: 2,
        reason: "Try release",
      })
    ).kind,
    "error",
  );
});
test("10.3 promotion and activation are distinct and recovery preserves the exact behavior", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await judge(r, id);
  const promote = {
    kind: "promote",
    id,
    base: 1,
    candidate: 2,
    reason: "Accepted creative tradeoffs",
  };
  const receipt = await action(r, promote);
  assert.deepEqual(await r.execute(receipt.command), {
    kind: "receipt",
    event: receipt.event,
    cursor: receipt.cursor,
  });
  await r.issue({ op: "send", text: "Current", recipients: ["Writer"] });
  assert.equal(
    (await r.until("completed", 2)).findLast((e) => e.generation)?.generation?.behavior,
    1,
  );
  await action(r, {
    kind: "activate",
    role: "Writer",
    version: 2,
    expected: 1,
    reason: "Adopt for this project",
  });
  await r.restart();
  await r.issue({ op: "send", text: "Current", recipients: ["Writer"] });
  assert.equal(
    (await r.until("completed", 3)).findLast((e) => e.generation)?.generation?.behavior,
    2,
  );
  const preview = await r.execute({
    op: "restorePreview",
    scope: r.scope,
    role: "Writer",
    version: 1,
  });
  assert.equal(preview.kind, "restorePreview");
  const selective = await r.execute({
    op: "restorePreview",
    scope: r.scope,
    role: "Writer",
    version: 1,
    components: ["instructions"],
  });
  assert(selective.kind === "restorePreview");
  assert.equal(selective.view.combination?.requiresComparison, true);
  assert.ok(selective.view.combination?.changes.instructions);

  assert.equal(
    (
      await attemptEvaluation(r, {
        kind: "restore",
        role: "Writer",
        version: 1,
        expected: 1,
        reason: "Stale",
      })
    ).kind,
    "error",
  );
  await action(r, {
    kind: "restore",
    role: "Writer",
    version: 1,
    expected: 2,
    reason: "Preserve subtle openings",
  });
  await r.issue({ op: "send", text: "Current", recipients: ["Writer"] });
  assert.equal(
    (await r.until("completed", 4)).findLast((e) => e.generation)?.generation?.behavior,
    1,
  );
  assert.equal((await inspect(r)).stable.find((p) => p.role === "Writer")?.version, 2);
});
test("10.5 quarantine fences an active writer across restart and blocks restoration", async (t) => {
  const inputs: string[] = [];
  const r = await room(t, scripted(inputs));
  const id = await sealed(r);
  await judge(r, id);
  await action(r, { kind: "promote", id, base: 1, candidate: 2, reason: "Release" });
  await action(r, { kind: "activate", role: "Writer", version: 2, expected: 1, reason: "Adopt" });
  await action(r, {
    kind: "quarantine",
    role: "Writer",
    version: 2,
    reason: "Confirmed safety violation",
  });
  await r.restart();
  await r.issue({ op: "send", text: "Quarantined", recipients: ["Writer"] });
  await r.until("stale");
  assert.equal(inputs.length, 5);
  await action(r, {
    kind: "restore",
    role: "Writer",
    version: 1,
    expected: 2,
    reason: "Restore a safe version",
  });
  assert.equal(
    (
      await attemptEvaluation(r, {
        kind: "activate",
        role: "Writer",
        version: 2,
        expected: 1,
        reason: "Rejected unsafe",
      })
    ).kind,
    "error",
  );
});
test("10.5 a confirmed quarantine stops an in-flight turn and fences its late callbacks", async (t) => {
  const provider = scripted([]);
  const ordinary = provider.stream;
  provider.stream = async function* (input) {
    if (input.text !== "Hold this turn") {
      yield* ordinary(input);
      return;
    }
    yield { type: "delta", sequence: 1, text: "Early" };
    if (!input.signal.aborted)
      await new Promise<void>((resolve) =>
        input.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    yield { type: "delta", sequence: 2, text: "LATE_QUARANTINED" };
    yield { type: "done", tokens: 5 };
  };
  const r = await room(t, provider);
  const id = await sealed(r);
  await judge(r, id);
  await action(r, { kind: "promote", id, base: 1, candidate: 2, reason: "Adoptable" });
  await action(r, { kind: "activate", role: "Writer", version: 2, expected: 1, reason: "Adopt" });
  await r.issue({ op: "send", text: "Hold this turn", recipients: ["Writer"] });
  await r.until("running", 2);
  await action(r, {
    kind: "quarantine",
    role: "Writer",
    version: 2,
    reason: "Confirmed violation",
  });
  assert.doesNotMatch(JSON.stringify(await r.until("stale")), /LATE_QUARANTINED/);
});
test("10.3 a crash after activation commit leaves one selection and one receipt", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await judge(r, id);
  await action(r, {
    kind: "promote",
    id,
    base: 1,
    candidate: 2,
    reason: "Release reviewed candidate",
  });
  const command = {
    op: "evaluate",
    scope: r.scope,
    id: "activation-crash",
    expected: (await r.feed()).length,
    action: {
      kind: "activate",
      role: "Writer",
      version: 2,
      expected: 1,
      reason: "Select reviewed version",
    },
  };
  await r.close();
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--import",
      new URL("../04/crash-preload.ts", import.meta.url).pathname,
      new URL("activation-child.ts", import.meta.url).pathname,
    ],
    {
      env: { PROFILE: r.dir, CUT: "2", MODE: "after", ACTIVATION: JSON.stringify(command) },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  const exited = once(child, "exit");
  try {
    for (let i = 0; i < 300 && !existsSync(join(r.dir, "barrier")) && child.exitCode === null; i++)
      await delay(10);
    assert.ok(existsSync(join(r.dir, "barrier")));
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
  await r.restart();
  const duplicate = await r.execute(command);
  assert.equal(duplicate.kind, "receipt");
  const result = await r.execute({ op: "releases", scope: r.scope });
  assert(result.kind === "releases");
  assert.deepEqual(
    result.view.selections.map((p) => [p.role, p.version]),
    [["Writer", 2]],
  );
  assert.equal(result.view.audit.filter((item) => item.action.kind === "activate").length, 1);
});

test("10.5 a vetted lesson needs separate activation and a dispute blocks its reuse", async (t) => {
  const inputs: string[] = [];
  const provider = scripted(inputs);
  const prompts: string[] = [];
  const stream = provider.stream;
  provider.stream = async function* (input) {
    prompts.push(input.brief);
    yield* stream(input);
  };
  const r = await room(t, provider);
  const source = await observe(r);
  const guidance = "Tie the opening to a concrete scene.";
  const { event: id } = await r.issue({
    op: "evolve",
    action: {
      ...f4.proposal,
      field: "lesson",
      after: guidance,
      before: "",
      author: source,
      evidence: [source],
      plan: { ...f4.proposal.plan, model: "scripted" },
    },
  });
  await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
  await r.issue({ op: "evolve", action: { kind: "run", id } });
  for (let i = 0; i < 100 && (await inspect(r)).studies[0]?.status === "running"; i++)
    await delay(10);
  await judge(r, id);
  await action(r, { kind: "promote", id, base: 1, candidate: 2, reason: "Vetted lesson" });
  await r.issue({ op: "send", text: "Before selection", recipients: ["Writer"] });
  await r.until("completed", 2);
  assert.doesNotMatch(prompts.at(-1) ?? "", /Tie the opening/);
  await action(r, {
    kind: "activate",
    role: "Writer",
    version: 2,
    expected: 1,
    reason: "Transfer to the project",
  });
  await r.issue({
    op: "send",
    text: "Review lesson and advise on restoring",
    recipients: ["Writer"],
  });
  const events = await r.until("completed", 3);
  assert.match(prompts.at(-1) ?? "", /Tie the opening/);
  const recommendation = events.findLast((e) => e.type === "completed")?.event;
  await action(r, {
    kind: "recommend",
    role: "Writer",
    version: 1,
    expected: 2,
    reason: "Reconsider applicability",
    source: recommendation,
  });
  await action(r, {
    kind: "dispute",
    role: "Writer",
    version: 2,
    reason: "Lesson no longer supported",
  });
  await action(r, {
    kind: "restore",
    role: "Writer",
    version: 1,
    expected: 2,
    reason: "Restore independent evidence",
  });
  assert.equal(
    (
      await attemptEvaluation(r, {
        kind: "activate",
        role: "Writer",
        version: 2,
        expected: 1,
        reason: "Old approval",
      })
    ).kind,
    "error",
  );
  const history = await r.execute({ op: "releases", scope: r.scope });
  assert(history.kind === "releases");
  assert(
    history.view.audit.some(
      (e) => e.action.kind === "recommend" && e.action.source === recommendation,
    ),
  );
});

test("10.5 restoring a safe pin after quarantine permits a fresh unique release comparison", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await judge(r, id);
  await action(r, { kind: "promote", id, base: 1, candidate: 2, reason: "Release" });
  await action(r, {
    kind: "quarantine",
    role: "Writer",
    version: 2,
    reason: "Confirmed violation",
  });
  await action(r, {
    kind: "restore",
    role: "Writer",
    version: 1,
    expected: 1,
    reason: "Establish a safe baseline",
  });
  assert.equal((await inspect(r)).stable.find((p) => p.role === "Writer")?.version, 1);
  await r.issue({ op: "send", text: "New safe baseline", recipients: ["Writer"] });
  const source = (await r.until("completed", 2)).findLast((e) => e.type === "completed")?.event;
  assert.ok(source);
  await r.issue({ op: "evolve", action: { kind: "observe", source, tactic: "A distinct scene" } });

  const fresh = await r.issue({
    op: "evolve",
    action: {
      ...f4.proposal,
      base: 1,
      author: source,
      evidence: [source],
      before: "",
      after: "Describe the scene in one vivid sentence.",
      plan: { ...f4.proposal.plan, model: "scripted" },
    },
  });
  assert.equal((await inspect(r)).studies.find((s) => s.id === fresh.event)?.variant.version, 3);
  await r.issue({ op: "evolve", action: { kind: "authorize", id: fresh.event, identity: false } });
});

test("10.3 old sealed candidates cannot reuse a release number after baseline recovery", async (t) => {
  const r = await room(t, scripted([]));
  const first = await sealed(r);
  const source = (await inspect(r)).observations[0]?.source;
  assert.ok(source);
  async function variant(base: number, after: string) {
    const { event: id } = await r.issue({
      op: "evolve",
      action: {
        ...f4.proposal,
        base,
        after,
        before: "",
        author: source,
        evidence: [source],
        plan: { ...f4.proposal.plan, model: "scripted" },
      },
    });
    await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
    await r.issue({ op: "evolve", action: { kind: "run", id } });
    for (
      let i = 0;
      i < 100 && (await inspect(r)).studies.find((s) => s.id === id)?.status === "running";
      i++
    )
      await delay(10);
    await judge(r, id);
    return id;
  }
  const old = await variant(1, "Describe an empty street.");
  await judge(r, first);
  await action(r, { kind: "promote", id: first, base: 1, candidate: 2, reason: "Release 2" });
  const current = await variant(2, "Ask about the street.");
  await action(r, { kind: "promote", id: current, base: 2, candidate: 3, reason: "Release 3" });
  await action(r, {
    kind: "quarantine",
    role: "Writer",
    version: 3,
    reason: "Confirmed violation",
  });
  await action(r, {
    kind: "restore",
    role: "Writer",
    version: 1,
    expected: 1,
    reason: "Select earlier safe baseline",
  });
  assert.equal(
    (
      await attemptEvaluation(r, {
        kind: "promote",
        id: old,
        base: 1,
        candidate: 2,
        reason: "Previously evaluated",
      })
    ).kind,
    "error",
  );
  const evidence = await readReview(r, old);
  assert(evidence.kind === "revealed");
  assert.equal(evidence.eligible, false);
});
test("10.3 version changes retire transitive dependencies across roles", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await judge(r, id);
  await action(r, { kind: "promote", id, base: 1, candidate: 2, reason: "Release" });
  await r.issue({ op: "pauseRoom" });
  const writer = await r.issue({ op: "send", text: "Write", recipients: ["Writer"] });
  const critic = await r.issue({
    op: "send",
    text: "Assess",
    recipients: ["Critic"],
    dependsOn: writer.event,
  });
  const editor = await r.issue({
    op: "send",
    text: "Edit",
    recipients: ["Editor"],
    dependsOn: critic.event,
  });
  await action(r, {
    kind: "activate",
    role: "Writer",
    version: 2,
    expected: 1,
    reason: "Move to reviewed version",
  });
  const stale = (await r.feed()).filter((e) => e.type === "stale").map((e) => e.task);
  assert.deepEqual(stale, [writer.event, critic.event, editor.event]);
});

test("10.1 disposing an unfinished blind review erases private judgments", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await action(r, { kind: "start", id });
  const review = await readReview(r, id);
  assert(review.kind === "blind");
  const sample = review.cases[0];
  assert.ok(sample);
  await action(r, {
    kind: "judge",
    id,
    caseId: sample.id,
    choice: "A",
    dimensions: ["A", "A", "A", "A"],
    note: "PRIVATE_DISPOSED_JUDGMENT",
    hardFailure: false,
  });
  await r.issue({ op: "evolve", action: { kind: "dispose", id } });
  assert.equal((await readReview(r, id)).kind, "error");
  const db = new DatabaseSync(join(r.dir, "room.sqlite"), { readOnly: true });
  try {
    const state = db.prepare("SELECT value FROM metadata WHERE key='experiments'").get();
    assert.doesNotMatch(String(state?.value), /PRIVATE_DISPOSED_JUDGMENT/);
  } finally {
    db.close();
  }
});

test("10.5 claim-time quarantine cancels the tasks queued later behind the blocked version", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await judge(r, id);
  await action(r, { kind: "promote", id, base: 1, candidate: 2, reason: "Release" });
  await action(r, { kind: "activate", role: "Writer", version: 2, expected: 1, reason: "Adopt" });
  await action(r, { kind: "quarantine", role: "Writer", version: 2, reason: "Confirmed issue" });
  await r.issue({ op: "pauseRoom" });
  const writer = await r.issue({ op: "send", text: "Write", recipients: ["Writer"] });
  const critic = await r.issue({
    op: "send",
    text: "Assess",
    recipients: ["Critic"],
    dependsOn: writer.event,
  });
  await r.issue({ op: "resumeRoom" });
  const stale = (await r.until("stale")).filter((e) => e.type === "stale").map((e) => e.task);
  assert.deepEqual(stale, [writer.event, critic.event]);
});

test("10.3 changing the project's pin preserves an independently frozen comparison", {
  timeout: 8000,
}, async (t) => {
  let hold = false;
  let release!: () => void;
  let observed!: (signal: AbortSignal) => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = new Promise<AbortSignal>((resolve) => {
    observed = resolve;
  });
  const provider = scripted([]);
  const stream = provider.stream;
  provider.stream = async function* (input) {
    if (hold && input.text === f4.proposal.plan.inputs[0]) {
      observed(input.signal);
      await new Promise<void>((resolve) => {
        if (input.signal.aborted) return resolve();
        input.signal.addEventListener("abort", () => resolve(), { once: true });
        void gate.then(resolve);
      });
      if (input.signal.aborted) return;
    }
    yield* stream(input);
  };
  const r = await room(t, provider);
  const first = await sealed(r);
  await judge(r, first);
  await action(r, { kind: "promote", id: first, base: 1, candidate: 2, reason: "Release" });
  const source = (await inspect(r)).observations[0]?.source;
  assert.ok(source);
  const { event: id } = await r.issue({
    op: "evolve",
    action: {
      ...f4.proposal,
      base: 2,
      author: source,
      evidence: [source],
      before: "",
      after: "Lead with a specific action.",
      plan: { ...f4.proposal.plan, model: "scripted" },
    },
  });
  await r.issue({ op: "evolve", action: { kind: "authorize", id, identity: false } });
  hold = true;
  await r.issue({ op: "evolve", action: { kind: "run", id } });
  const signal = await running;
  try {
    await action(r, {
      kind: "activate",
      role: "Writer",
      version: 2,
      expected: 1,
      reason: "Adopt independently",
    });
    assert.equal(signal.aborted, false);
  } finally {
    release();
  }
  for (
    let i = 0;
    i < 100 && (await inspect(r)).studies.find((s) => s.id === id)?.status === "running";
    i++
  )
    await delay(10);
  assert.equal((await inspect(r)).studies.find((s) => s.id === id)?.status, "sealed");
});

test("10.5 claim-time quarantine returns a blocked studio plan to approval", async (t) => {
  const r = await room(t, scripted([]));
  const id = await sealed(r);
  await judge(r, id);
  await action(r, { kind: "promote", id, base: 1, candidate: 2, reason: "Release" });
  await action(r, { kind: "activate", role: "Writer", version: 2, expected: 1, reason: "Adopt" });
  await action(r, { kind: "quarantine", role: "Writer", version: 2, reason: "Confirmed issue" });
  const brief = {
    format: "Short",
    intent: "Surprise",
    audience: "Gardeners",
    constraints: "30 seconds",
  };
  await r.issue({ action: { kind: "brief", brief, limit: 10 } });
  const latest = async () => (await r.feed()).findLast((e) => e.direction)?.direction;
  const pending = (await latest())?.pending;
  assert(pending);
  await r.issue({ action: { kind: "accept", id: pending.id } });
  await r.until("stale");
  assert((await latest())?.pending);
});
