import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "../../src/app/index.ts";
import type { DirectionAction } from "../../src/direction/types.ts";
import type { Request, Scope } from "../../src/studio/contracts.ts";

type ScopedRequest = Extract<Request, { scope: Scope }>;
type IssueInput = ScopedRequest extends infer R
  ? R extends ScopedRequest
    ? Omit<R, "scope" | "id" | "expected">
    : never
  : never;

const lines = {
  hook: "A visitor arrives.",
  body: "They notice a blue light.",
  ending: "The door closes.",
};
const brief = {
  kind: "brief" as const,
  limit: 8,
  brief: {
    format: "30 second Short",
    intent: "A quiet mystery",
    audience: "Curious viewers",
    constraints: "One room",
  },
} satisfies Extract<DirectionAction, { kind: "brief" }>;

test("11.3 approved merge appends selected source text with both parents and attribution", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "timeline-merge-"));
  let app = await openApp(directory);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const main = root.scope;

  async function issue(scope: Scope, request: IssueInput) {
    const opened = await app.execute({ op: "open", timeline: scope.timeline });
    assert.equal(opened.kind, "room");
    return app.execute({
      ...request,
      scope: opened.scope,
      id: randomUUID(),
      expected: opened.cursor,
    });
  }

  assert.equal((await issue(main, { op: "direct", action: brief })).kind, "receipt");
  assert.equal(
    (await issue(main, { op: "direct", action: { kind: "resolve", text: "Use a quiet reveal" } }))
      .kind,
    "receipt",
  );
  const feed = await app.execute({ op: "feed", scope: main, after: 0 });
  assert.equal(feed.kind, "feed");
  const decision = feed.events.findLast((event) => event.type === "resolve")?.event;
  assert.ok(decision);
  assert.equal(
    (
      await issue(main, {
        op: "script",
        action: { kind: "create", decision, lines, reason: "Approved opening direction" },
      })
    ).kind,
    "receipt",
  );

  const beforeFork = await app.execute({ op: "open", timeline: main.timeline });
  assert.equal(beforeFork.kind, "room");
  const fork = await app.execute({
    op: "fork",
    scope: main,
    id: randomUUID(),
    expected: beforeFork.cursor,
    cutoff: beforeFork.cursor,
    name: "Alternative ending",
  });
  assert.equal(fork.kind, "receipt");
  const source = await app.execute({ op: "open", timeline: fork.event });
  assert.equal(source.kind, "room");

  const sourceEdit = await issue(source.scope, {
    op: "script",
    action: {
      kind: "edit",
      base: 1,
      section: "ending",
      text: "The light follows them.",
      reason: "Try a softer close",
    },
  });
  assert.equal(sourceEdit.kind, "receipt");
  const targetEdit = await issue(main, {
    op: "script",
    action: {
      kind: "edit",
      base: 1,
      section: "hook",
      text: "A late visitor arrives.",
      reason: "Clarify the hook",
    },
  });
  assert.equal(targetEdit.kind, "receipt");

  const comparison = await app.execute({
    op: "compare",
    scope: main,
    source: source.scope.timeline,
  });
  assert.equal(comparison.kind, "comparisonView", JSON.stringify(comparison));
  if (comparison.kind !== "comparisonView") return;
  assert.equal(comparison.source.lines.ending, "The light follows them.");
  assert.equal(comparison.target.lines.hook, "A late visitor arrives.");

  const command = {
    op: "merge" as const,
    scope: main,
    id: randomUUID(),
    expected: comparison.targetHead,
    review: comparison.review,
    sections: ["ending"] as const,
    reason: "Keep the source branch's ending",
    confirm: true as const,
  };
  const merged = await app.execute(command);
  assert.equal(merged.kind, "receipt", JSON.stringify(merged));
  assert.deepEqual(
    await app.execute(command),
    merged,
    "an identical retry returns the original receipt",
  );

  const targetFeed = await app.execute({ op: "feed", scope: main, after: 0 });
  assert.equal(targetFeed.kind, "feed");
  const revision = targetFeed.events.findLast((event) => event.script)?.script?.history.at(-1);
  assert.ok(revision);
  assert.equal(revision.parent, comparison.target.id);
  assert.deepEqual(revision.lines, {
    hook: "A late visitor arrives.",
    body: lines.body,
    ending: "The light follows them.",
  });
  assert.deepEqual(revision.merge, {
    timeline: source.scope.timeline,
    revision: comparison.source.id,
    sections: { ending: { author: "creator", revision: 2 } },
  });

  const sourceFeed = await app.execute({ op: "feed", scope: source.scope, after: 0 });
  assert.equal(sourceFeed.kind, "feed");
  assert.equal(
    sourceFeed.events.findLast((event) => event.script)?.script?.history.at(-1)?.lines.ending,
    "The light follows them.",
  );

  assert.equal(
    (await issue(main, { op: "script", action: { kind: "approve", base: revision.id } })).kind,
    "receipt",
  );
  const exported = {
    kind: "export",
    revision: revision.id,
    text: ["A late visitor arrives.", lines.body, "The light follows them."].join("\n"),
  };
  assert.deepEqual(
    await app.execute({ op: "export", scope: main, revision: revision.id }),
    exported,
  );
  await app.close();
  app = await openApp(directory);
  assert.deepEqual(
    await app.execute({ op: "export", scope: main, revision: revision.id }),
    exported,
  );

  assert.equal(
    (
      await issue(main, {
        op: "script",
        action: {
          kind: "restore",
          base: revision.id,
          revision: 1,
          reason: "Return to the earlier script",
        },
      })
    ).kind,
    "receipt",
  );
  const afterRestore = await app.execute({ op: "feed", scope: main, after: 0 });
  assert.equal(afterRestore.kind, "feed");
  const restored = afterRestore.events.findLast((entry) => entry.script)?.script?.history.at(-1);
  assert.ok(restored);
  assert.equal(restored.parent, revision.id);
  assert.equal(restored.restored, 1);
  assert.deepEqual(restored.lines, lines);
  assert.equal(
    (await app.execute({ op: "export", scope: main, revision: restored.id })).kind,
    "error",
  );
  await issue(main, { op: "script", action: { kind: "approve", base: restored.id } });
  const restoredExport = {
    kind: "export",
    revision: restored.id,
    text: [lines.hook, lines.body, lines.ending].join("\n"),
  };
  await app.close();
  app = await openApp(directory);
  assert.deepEqual(
    await app.execute({ op: "export", scope: main, revision: restored.id }),
    restoredExport,
  );
});

test("11.3 source or target changes invalidate the reviewed merge", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "timeline-stale-merge-"));
  const app = await openApp(directory);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  const opened = await app.execute({ op: "open" });
  assert.equal(opened.kind, "room");
  const main = opened.scope;
  async function issue(scope: Scope, request: IssueInput) {
    const room = await app.execute({ op: "open", timeline: scope.timeline });
    assert.equal(room.kind, "room");
    return app.execute({ ...request, scope: room.scope, id: randomUUID(), expected: room.cursor });
  }
  await issue(main, { op: "direct", action: brief });
  await issue(main, { op: "direct", action: { kind: "resolve", text: "Keep the reveal quiet" } });
  const feed = await app.execute({ op: "feed", scope: main, after: 0 });
  assert.equal(feed.kind, "feed");
  const decision = feed.events.findLast((event) => event.type === "resolve")?.event;
  assert.ok(decision);
  await issue(main, {
    op: "script",
    action: { kind: "create", decision, lines, reason: "Initial script" },
  });
  const base = await app.execute({ op: "open", timeline: main.timeline });
  assert.equal(base.kind, "room");
  const fork = await app.execute({
    op: "fork",
    scope: main,
    id: randomUUID(),
    expected: base.cursor,
    cutoff: base.cursor,
    name: "Source",
  });
  assert.equal(fork.kind, "receipt");
  const source = await app.execute({ op: "open", timeline: fork.event });
  assert.equal(source.kind, "room");
  const comparison = await app.execute({
    op: "compare",
    scope: main,
    source: source.scope.timeline,
  });
  assert.equal(comparison.kind, "comparisonView", JSON.stringify(comparison));
  if (comparison.kind !== "comparisonView") return;

  await issue(main, { op: "post", text: "A later target event changes its reviewed head" });
  const changedTarget = await app.execute({ op: "open", timeline: main.timeline });
  assert.equal(changedTarget.kind, "room");
  const stale = await app.execute({
    op: "merge",
    scope: main,
    id: randomUUID(),
    expected: changedTarget.cursor,
    review: comparison.review,
    sections: ["ending"],
    reason: "Accept reviewed ending",
    confirm: true,
  });
  assert.deepEqual(stale, { kind: "error", code: "conflict" });
  const after = await app.execute({ op: "feed", scope: main, after: 0 });
  assert.equal(after.kind, "feed");
  assert.equal(after.events.findLast((event) => event.script)?.script?.history.length, 1);
});

test("11.3 stale source and revoked source reviews cannot merge", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "timeline-revoked-merge-"));
  const app = await openApp(directory);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  const opened = await app.execute({ op: "open" });
  assert.equal(opened.kind, "room");
  const target = opened.scope;
  async function issue(scope: Scope, request: IssueInput) {
    const room = await app.execute({ op: "open", timeline: scope.timeline });
    assert.equal(room.kind, "room");
    return app.execute({ ...request, scope: room.scope, id: randomUUID(), expected: room.cursor });
  }
  await issue(target, { op: "direct", action: brief });
  await issue(target, { op: "direct", action: { kind: "resolve", text: "Keep the reveal quiet" } });
  const targetFeed = await app.execute({ op: "feed", scope: target, after: 0 });
  assert.equal(targetFeed.kind, "feed");
  const decision = targetFeed.events.findLast((event) => event.type === "resolve")?.event;
  assert.ok(decision);
  await issue(target, {
    op: "script",
    action: { kind: "create", decision, lines, reason: "Initial script" },
  });
  const main = await app.execute({ op: "open", timeline: target.timeline });
  assert.equal(main.kind, "room");
  const fork = await app.execute({
    op: "fork",
    scope: target,
    id: randomUUID(),
    expected: main.cursor,
    cutoff: main.cursor,
    name: "Source",
  });
  assert.equal(fork.kind, "receipt");
  const source = await app.execute({ op: "open", timeline: fork.event });
  assert.equal(source.kind, "room");

  const firstReview = await app.execute({
    op: "compare",
    scope: target,
    source: source.scope.timeline,
  });
  assert.equal(firstReview.kind, "comparisonView", JSON.stringify(firstReview));
  if (firstReview.kind !== "comparisonView") return;
  await issue(source.scope, {
    op: "script",
    action: {
      kind: "edit",
      base: 1,
      section: "ending",
      text: "A changed source ending.",
      reason: "Revise the branch",
    },
  });
  const currentTarget = await app.execute({ op: "open", timeline: target.timeline });
  assert.equal(currentTarget.kind, "room");
  assert.deepEqual(
    await app.execute({
      op: "merge",
      scope: target,
      id: randomUUID(),
      expected: currentTarget.cursor,
      review: firstReview.review,
      sections: ["ending"],
      reason: "Accept the earlier source review",
      confirm: true,
    }),
    { kind: "error", code: "conflict" },
  );

  const secondReview = await app.execute({
    op: "compare",
    scope: target,
    source: source.scope.timeline,
  });
  assert.equal(secondReview.kind, "comparisonView", JSON.stringify(secondReview));
  if (secondReview.kind !== "comparisonView") return;
  assert.equal(
    (await issue(target, { op: "revokeTimeline", source: source.scope.timeline, confirm: true }))
      .kind,
    "receipt",
  );
  const afterRevoke = await app.execute({ op: "open", timeline: target.timeline });
  assert.equal(afterRevoke.kind, "room");
  assert.deepEqual(
    await app.execute({
      op: "merge",
      scope: target,
      id: randomUUID(),
      expected: afterRevoke.cursor,
      review: secondReview.review,
      sections: ["ending"],
      reason: "Accept a revoked source review",
      confirm: true,
    }),
    { kind: "error", code: "conflict" },
  );
  assert.deepEqual(
    await app.execute({ op: "compare", scope: target, source: source.scope.timeline }),
    { kind: "error", code: "denied" },
  );
});

test("11.5 source withdrawal removes an approved merge from a restored root backup", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "timeline-merge-backup-"));
  const destination = join(directory, "before-withdrawal");
  let inFlight: AbortSignal | undefined;
  const app = await openApp(directory, undefined, {
    model: "echo-script",
    async *stream({ text, signal }) {
      if (text.includes("Hold this draft")) {
        inFlight = signal;
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      }
      yield { type: "delta", text, sequence: 1 };
      yield { type: "done", tokens: 10 };
    },
  });
  let image: Awaited<ReturnType<typeof openApp>> | undefined;
  t.after(async () => {
    await image?.close();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const main = root.scope;
  async function issue(scope: Scope, request: IssueInput) {
    const opened = await app.execute({ op: "open", timeline: scope.timeline });
    assert.equal(opened.kind, "room");
    return app.execute({
      ...request,
      scope: opened.scope,
      id: randomUUID(),
      expected: opened.cursor,
    });
  }

  await issue(main, { op: "direct", action: brief });
  await issue(main, { op: "direct", action: { kind: "resolve", text: "Show the blue light" } });
  const direction = await app.execute({ op: "feed", scope: main, after: 0 });
  assert.equal(direction.kind, "feed");
  const decision = direction.events.findLast((event) => event.type === "resolve")?.event;
  assert.ok(decision);
  await issue(main, {
    op: "script",
    action: { kind: "create", decision, lines, reason: "Initial script" },
  });

  const beforeFork = await app.execute({ op: "open", timeline: main.timeline });
  assert.equal(beforeFork.kind, "room");
  const fork = await app.execute({
    op: "fork",
    scope: main,
    id: randomUUID(),
    expected: beforeFork.cursor,
    cutoff: beforeFork.cursor,
    name: "Source branch",
  });
  assert.equal(fork.kind, "receipt");
  const source = await app.execute({ op: "open", timeline: fork.event });
  assert.equal(source.kind, "room");
  const sibling = await issue(main, {
    op: "fork",
    cutoff: beforeFork.cursor,
    name: "Third cut",
  });
  assert.equal(sibling.kind, "receipt");
  const third = await app.execute({ op: "open", timeline: sibling.event });
  assert.equal(third.kind, "room");
  const secret = "Source-only ending marker 11-merge-backup";
  await issue(source.scope, {
    op: "script",
    action: {
      kind: "edit",
      base: 1,
      section: "ending",
      text: secret,
      reason: "Try another ending",
    },
  });

  const comparison = await app.execute({
    op: "compare",
    scope: main,
    source: source.scope.timeline,
  });
  assert.equal(comparison.kind, "comparisonView", JSON.stringify(comparison));
  if (comparison.kind !== "comparisonView") return;
  const accepted = await app.execute({
    op: "merge",
    scope: main,
    id: randomUUID(),
    expected: comparison.targetHead,
    review: comparison.review,
    sections: ["ending"],
    reason: "Accept the alternative ending",
    confirm: true,
  });
  assert.equal(accepted.kind, "receipt", JSON.stringify(accepted));

  const merged = await app.execute({ op: "feed", scope: main, after: 0 });
  assert.equal(merged.kind, "feed");
  const revision = merged.events.findLast((event) => event.script)?.script?.history.at(-1);
  assert.ok(revision);
  await issue(main, { op: "script", action: { kind: "approve", base: revision.id } });
  const relay = await app.execute({ op: "compare", scope: third.scope, source: main.timeline });
  assert.equal(relay.kind, "comparisonView");
  const forwarded = await issue(third.scope, {
    op: "merge",
    review: relay.review,
    sections: ["ending"],
    confirm: true,
    reason: "Keep the close",
  });
  assert.equal(forwarded.kind, "receipt");
  await issue(third.scope, { op: "script", action: { kind: "approve", base: 2 } });
  const copy = await app.execute({ op: "export", scope: third.scope, revision: 2 });
  assert.equal(copy.kind, "export");
  assert.ok(copy.text.includes(secret));
  const relayScope = third.scope;
  async function generate(text: string, replyTo?: string) {
    const result = await issue(relayScope, {
      op: "send",
      text,
      ...(replyTo ? { replyTo, recipients: ["Critic"] } : {}),
    });
    assert.equal(result.kind, "receipt");
    for (let i = 0; i < 200; i++) {
      const feed = await app.execute({ op: "feed", scope: relayScope, after: result.cursor });
      assert.equal(feed.kind, "feed");
      const done = feed.events.find((e) => e.type === "completed");
      if (done) {
        assert.ok(feed.events.some((e) => e.type === "batch" && e.text?.includes(secret)));
        return done.event;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error("Expected a completed draft");
  }
  const draft = await generate("@Writer read the current script");
  await generate("Review the ending", draft);
  assert.deepEqual(await app.execute({ op: "backup", destination }), { kind: "backup" });
  image = await openApp(destination);
  assert.deepEqual(await image.execute({ op: "export", scope: main, revision: revision.id }), {
    kind: "export",
    revision: revision.id,
    text: [lines.hook, lines.body, secret].join("\n"),
  });

  assert.equal(
    (await issue(relayScope, { op: "send", text: "@Writer Hold this draft" })).kind,
    "receipt",
  );
  for (let i = 0; i < 200 && !inFlight; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(inFlight);
  const current = await app.execute({ op: "open", timeline: main.timeline });
  assert.equal(current.kind, "room");
  assert.equal(
    (
      await app.execute({
        op: "revokeTimeline",
        scope: main,
        id: randomUUID(),
        expected: current.cursor,
        source: source.scope.timeline,
        confirm: true,
      })
    ).kind,
    "receipt",
  );

  assert.equal(inFlight.aborted, true);
  assert.deepEqual(await image.execute({ op: "export", scope: main, revision: revision.id }), {
    kind: "error",
    code: "denied",
  });
  for (const profile of [app, image]) {
    assert.deepEqual(await profile.execute({ op: "export", scope: third.scope, revision: 2 }), {
      kind: "error",
      code: "denied",
    });
    const history = await profile.execute({ op: "feed", scope: third.scope, after: 0 });
    assert.equal(history.kind, "feed");
    assert.ok(!JSON.stringify(history).includes(secret));
  }
  const afterWithdrawal = await image.execute({ op: "feed", scope: main, after: 0 });
  assert.equal(afterWithdrawal.kind, "feed");
  assert.doesNotMatch(JSON.stringify(afterWithdrawal), /Source-only ending marker 11-merge-backup/);
});
