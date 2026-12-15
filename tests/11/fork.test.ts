import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "../../src/app/index.ts";

test("11.1 fork reads only the committed prefix after restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "fork-"));
  let app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const scope = root.scope;
  for (const [expected, text] of ["first", "later"].entries())
    assert.equal(
      (await app.execute({ op: "post", scope, expected, text, id: text })).kind,
      "receipt",
    );
  const fork = await app.execute({
    op: "fork",
    scope,
    id: "fork",
    expected: 2,
    cutoff: 1,
    name: "B",
  });
  assert.equal(fork.kind, "receipt");
  await app.close();
  app = await openApp(dir);
  const child = await app.execute({ op: "open", timeline: fork.event });
  assert.equal(child.kind, "room");
  const page = await app.execute({ op: "read", scope: child.scope });
  assert.equal(page.kind, "page");
  assert.deepEqual(
    page.messages.map((m) => m.text),
    ["first"],
  );
});
test("11.1 preference at the cutoff survives a later correction without inheriting work", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pref-"));
  const app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const scope = root.scope;
  for (const [expected, text] of ["quiet", "loud"].entries())
    assert.equal(
      (
        await app.execute({
          op: "memory",
          scope,
          expected,
          id: text,
          action: {
            kind: "save",
            id: "tone",
            text,
            source: "preference",
            section: "hook",
            links: [],
          },
        })
      ).kind,
      "receipt",
    );
  const branch = await app.execute({
    op: "fork",
    scope,
    id: "fork",
    expected: 2,
    cutoff: 1,
    name: "B",
  });
  assert.equal(branch.kind, "receipt");
  const child = await app.execute({ op: "open", timeline: branch.event });
  assert.equal(child.kind, "room");
  const feed = await app.execute({ op: "feed", scope: child.scope, after: 0 });
  assert.equal(feed.kind, "feed");
  assert.deepEqual(
    feed.events.flatMap((e) => e.memory?.sources.map((s) => s.text) ?? []),
    ["quiet"],
  );
  assert.ok(!JSON.stringify(feed).includes("loud"));
});
test("11.2 nested sibling isolation and shared scheduler route branch work", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "schedule-"));
  const { openStore } = await import("../../src/store/index.ts");
  const store = await openStore(dir);
  t.after(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await store.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const branch = await store.execute({
    op: "fork",
    scope: root.scope,
    id: "fork",
    expected: 0,
    cutoff: 0,
    name: "B",
  });
  assert.equal(branch.kind, "receipt");
  const child = await store.execute({ op: "open", timeline: branch.event });
  assert.equal(child.kind, "room");
  const sent = await store.execute({
    op: "send",
    scope: child.scope,
    id: "child-send",
    expected: child.cursor,
    text: "child secret",
  });
  assert.equal(sent.kind, "receipt");
  const claim = await store.internal({ op: "claim", local: true, model: "fixture" });
  assert.equal(claim.kind, "claim");
  assert.match(claim.text, /child secret/);
  assert.equal((await store.internal({ op: "claim", local: true, model: "fixture" })).kind, "idle");
  await store.internal({
    op: "publish",
    attempt: claim.attempt,
    sequence: 1,
    text: "branch response",
  });
  await store.internal({ op: "finish", attempt: claim.attempt, tokens: 2 });
  const rootFeed = await store.execute({ op: "feed", scope: root.scope, after: 0 });
  assert.equal(rootFeed.kind, "feed");
  assert.ok(!JSON.stringify(rootFeed).includes("secret"));
  assert.ok(!JSON.stringify(rootFeed).includes("response"));
});
test("11.5 parent revokes source and descendants across restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "withdraw-"));
  let app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const fork = await app.execute({
    op: "fork",
    scope: root.scope,
    id: "fork",
    expected: 0,
    cutoff: 0,
    name: "B",
  });
  assert.equal(fork.kind, "receipt");
  const child = await app.execute({ op: "open", timeline: fork.event });
  assert.equal(child.kind, "room");
  const nested = await app.execute({
    op: "fork",
    scope: child.scope,
    id: "nested",
    expected: child.cursor,
    cutoff: child.cursor,
    name: "C",
  });
  assert.equal(nested.kind, "receipt");
  const revoked = await app.execute({
    op: "revokeTimeline",
    scope: root.scope,
    id: "revoke",
    source: child.scope.timeline,
    expected: 0,
    confirm: true,
  });
  assert.equal(revoked.kind, "receipt");
  await app.close();
  app = await openApp(dir);
  assert.deepEqual(await app.execute({ op: "open", timeline: fork.event }), {
    kind: "error",
    code: "denied",
  });
  for (const name of ["B", "guess"]) {
    assert.deepEqual(
      await app.execute({
        op: "fork",
        scope: root.scope,
        id: "fork",
        expected: 0,
        cutoff: 0,
        name,
      }),
      { kind: "error", code: "denied" },
      "replaying a withdrawn fork must not confirm a name or return its timeline ID",
    );
  }
  assert.deepEqual(await app.execute({ op: "open", timeline: nested.event }), {
    kind: "error",
    code: "denied",
  });
});
test("11.2 descendant cannot delete an ancestor note", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ancestor-"));
  const app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const note = await app.execute({
    op: "post",
    scope: root.scope,
    id: "note",
    expected: 0,
    text: "parent owns this",
  });
  assert.equal(note.kind, "receipt");
  const fork = await app.execute({
    op: "fork",
    scope: root.scope,
    id: "fork",
    expected: 1,
    cutoff: 1,
    name: "B",
  });
  assert.equal(fork.kind, "receipt");
  const child = await app.execute({ op: "open", timeline: fork.event });
  assert.equal(child.kind, "room");
  assert.deepEqual(
    await app.execute({
      op: "delete",
      scope: child.scope,
      id: "delete",
      expected: child.cursor,
      event: note.event,
      confirm: true,
    }),
    { kind: "error", code: "denied" },
  );
});
test("11.2 nested fork inherits only bounded ancestry and isolates direct references", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nested-"));
  const app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const a = await app.execute({ op: "post", scope: root.scope, id: "a", expected: 0, text: "A" });
  assert.equal(a.kind, "receipt");
  const b = await app.execute({
    op: "fork",
    scope: root.scope,
    id: "b",
    expected: a.cursor,
    cutoff: a.cursor,
    name: "B",
  });
  assert.equal(b.kind, "receipt");
  const rb = await app.execute({ op: "open", timeline: b.event });
  assert.equal(rb.kind, "room");
  const note = await app.execute({
    op: "post",
    scope: rb.scope,
    id: "bnote",
    expected: rb.cursor,
    text: "B",
  });
  assert.equal(note.kind, "receipt");
  const c = await app.execute({
    op: "fork",
    scope: rb.scope,
    id: "c",
    expected: note.cursor,
    cutoff: note.cursor,
    name: "C",
  });
  assert.equal(c.kind, "receipt");
  const late = await app.execute({
    op: "post",
    scope: root.scope,
    id: "late",
    expected: a.cursor,
    text: "LATER",
  });
  assert.equal(late.kind, "receipt");
  const rc = await app.execute({ op: "open", timeline: c.event });
  assert.equal(rc.kind, "room");
  const page = await app.execute({ op: "read", scope: rc.scope });
  assert.equal(page.kind, "page");
  assert.deepEqual(
    page.messages.map((m) => m.text),
    ["A", "B"],
  );
  assert.deepEqual(await app.execute({ op: "preview", scope: rc.scope, event: late.event }), {
    kind: "error",
    code: "denied",
  });
  assert.deepEqual(await app.execute({ op: "read", scope: { ...rc.scope, project: "foreign" } }), {
    kind: "error",
    code: "denied",
  });
});
test("11.5 restored backup obeys a later source withdrawal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "backup-branch-"));
  const dest = dir + "-image";
  const app = await openApp(dir);
  let image: Awaited<ReturnType<typeof openApp>> | undefined;
  t.after(async () => {
    await image?.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
    await rm(dest, { recursive: true, force: true });
  });
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const fork = await app.execute({
    op: "fork",
    scope: root.scope,
    id: "fork",
    expected: 0,
    cutoff: 0,
    name: "B",
  });
  assert.equal(fork.kind, "receipt");
  assert.equal((await app.execute({ op: "backup", destination: dest })).kind, "backup");
  image = await openApp(dest);
  assert.equal((await image.execute({ op: "open", timeline: fork.event })).kind, "room");
  assert.equal(
    (
      await app.execute({
        op: "revokeTimeline",
        scope: root.scope,
        id: "revoke",
        expected: 0,
        source: fork.event,
        confirm: true,
      })
    ).kind,
    "receipt",
  );
  assert.deepEqual(await image.execute({ op: "open", timeline: fork.event }), {
    kind: "error",
    code: "denied",
  });
});
test("11.5 removed parent memory cannot remain in a child manifest", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "memory-withdraw-"));
  const app = await openApp(dir);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const saved = await app.execute({
    op: "memory",
    scope: root.scope,
    id: "memory",
    expected: 0,
    action: {
      kind: "save",
      source: "original",
      id: "secret",
      section: "body",
      text: "private fact",
      links: [],
    },
  });
  assert.equal(saved.kind, "receipt");
  const branch = await app.execute({
    op: "fork",
    scope: root.scope,
    id: "fork",
    expected: saved.cursor,
    cutoff: saved.cursor,
    name: "B",
  });
  assert.equal(branch.kind, "receipt");
  assert.equal(
    (
      await app.execute({
        op: "memory",
        scope: root.scope,
        id: "remove",
        expected: saved.cursor,
        action: { kind: "remove", id: "secret", confirm: true },
      })
    ).kind,
    "receipt",
  );
  const child = await app.execute({ op: "open", timeline: branch.event });
  assert.equal(child.kind, "room");
  const feed = await app.execute({ op: "feed", scope: child.scope, after: 0 });
  assert.equal(feed.kind, "feed");
  assert.ok(!JSON.stringify(feed).includes("private fact"));
  const update = await app.execute({ op: "feed", scope: child.scope, after: branch.cursor });
  assert.equal(update.kind, "feed");
  assert.ok(
    update.events.some((e) => e.memory?.sources.length === 0),
    "connected viewers receive the source withdrawal",
  );
});
test("11.5 withdrawing an active branch cancels its provider", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cancel-branch-"));
  let began: () => void = () => {};
  const started = new Promise<void>((r) => {
    began = r;
  });
  let aborted = false;
  const app = await openApp(dir, undefined, {
    model: "fixture",
    local: true,
    async *stream({ signal }) {
      began();
      await new Promise<void>((r) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            r();
          },
          { once: true },
        );
      });
      yield { type: "done", tokens: 0 };
    },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const b = await app.execute({
    op: "fork",
    scope: root.scope,
    id: "fork",
    expected: 0,
    cutoff: 0,
    name: "B",
  });
  assert.equal(b.kind, "receipt");
  const child = await app.execute({ op: "open", timeline: b.event });
  assert.equal(child.kind, "room");
  await app.execute({
    op: "send",
    scope: child.scope,
    id: "send",
    expected: child.cursor,
    text: "explore",
  });
  await started;
  assert.equal(
    (
      await app.execute({
        op: "revokeTimeline",
        scope: root.scope,
        id: "withdraw",
        expected: 0,
        source: b.event,
        confirm: true,
      })
    ).kind,
    "receipt",
  );
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(aborted);
});
test("11.1 first timeline upgrade preserves a closed preupgrade image", async (t) => {
  const { chmod, copyFile, mkdir, readdir } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "upgrade-"));
  let app: Awaited<ReturnType<typeof openApp>> | null = null;
  t.after(async () => {
    if (app) await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  app = await openApp(dir);
  const root = await app.execute({ op: "open" });
  assert.equal(root.kind, "room");
  await app.execute({
    op: "post",
    scope: root.scope,
    id: "note",
    expected: 0,
    text: "legacy note",
  });
  await app.close();
  app = null;
  const fixture = new (await import("node:sqlite")).DatabaseSync(join(dir, "room.sqlite"));
  fixture.exec(
    "DROP TABLE branches; DROP TABLE branchData; DROP TABLE forkState; DROP TABLE projectAllowance; DELETE FROM metadata WHERE key IN ('timelineSchema','timelineUpgradeBackup')",
  );
  fixture.close();
  app = await openApp(dir);
  const files = await readdir(dir);
  const image = files.find((n) => n.startsWith("pre-timelines-") && n.endsWith(".sqlite"));
  assert.ok(image);
  const recoveryDir = join(dir, "recovery");
  await mkdir(recoveryDir, { mode: 0o700 });
  const recoveryFile = join(recoveryDir, "room.sqlite");
  await copyFile(join(dir, image), recoveryFile);
  await chmod(recoveryFile, 0o600);
  const recovery = await openApp(recoveryDir);
  try {
    const restored = await recovery.execute({ op: "open" });
    assert.equal(restored.kind, "room");
    const feed = await recovery.execute({ op: "feed", scope: root.scope, after: 0 });
    assert.equal(feed.kind, "feed");
    assert.match(JSON.stringify(feed.events), /legacy note/);
    assert.deepEqual(
      await recovery.execute({
        op: "post",
        id: "forbidden",
        scope: root.scope,
        expected: 1,
        text: "edit",
      }),
      { kind: "error", code: "denied" },
    );
  } finally {
    await recovery.close();
  }
});
test("11.2 queued branches make fair progress through one shared slot", async (t) => {
  const { openStore } = await import("../../src/store/index.ts");
  const dir = await mkdtemp(join(tmpdir(), "fair-"));
  const store = await openStore(dir);
  t.after(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await store.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const fork = await store.execute({
    op: "fork",
    scope: root.scope,
    id: "fork",
    expected: 0,
    cutoff: 0,
    name: "B",
  });
  assert.equal(fork.kind, "receipt");
  const child = await store.execute({ op: "open", timeline: fork.event });
  assert.equal(child.kind, "room");
  for (const [scope, label] of [
    [root.scope, "A"],
    [child.scope, "B"],
  ] as const) {
    for (const number of [1, 2]) {
      const room = await store.execute({ op: "open", timeline: scope.timeline });
      assert.equal(room.kind, "room");
      assert.equal(
        (
          await store.execute({
            op: "send",
            scope,
            id: label + number,
            expected: room.cursor,
            text: label + number,
          })
        ).kind,
        "receipt",
      );
    }
  }
  const order: string[] = [];
  for (let n = 0; n < 4; n++) {
    const claim = await store.internal({ op: "claim", local: true, model: "fixture" });
    assert.equal(claim.kind, "claim");
    order.push(claim.text);
    await store.internal({ op: "finish", attempt: claim.attempt, tokens: 1 });
  }
  assert.deepEqual(order, ["A1", "B1", "A2", "B2"]);
});
test("11.2 global quarantine fences an inherited branch behavior", async (t) => {
  const { openStore } = await import("../../src/store/index.ts");
  const dir = await mkdtemp(join(tmpdir(), "quarantine-branch-"));
  const store = await openStore(dir);
  t.after(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await store.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const fork = await store.execute({
    op: "fork",
    scope: root.scope,
    id: "fork",
    expected: 0,
    cutoff: 0,
    name: "B",
  });
  assert.equal(fork.kind, "receipt");
  const child = await store.execute({ op: "open", timeline: fork.event });
  assert.equal(child.kind, "room");
  assert.equal(
    (
      await store.execute({
        op: "send",
        scope: child.scope,
        id: "send",
        expected: child.cursor,
        text: "generate",
      })
    ).kind,
    "receipt",
  );
  const q = await store.execute({
    op: "evaluate",
    scope: root.scope,
    id: "quarantine",
    expected: 0,
    action: { kind: "quarantine", role: "Writer", version: 1, reason: "invalid behavior" },
  });
  assert.equal(q.kind, "receipt");
  assert.equal((await store.internal({ op: "claim", local: true, model: "fixture" })).kind, "idle");
  const feed = await store.execute({ op: "feed", scope: child.scope, after: 0 });
  assert.equal(feed.kind, "feed");
  assert.ok(feed.events.some((e) => e.type === "stale" && e.trigger === "Behavior unavailable"));
});

test("11.2 exhausted shared allowance settles queued sibling turns and rejects new work", async (t) => {
  const { openStore } = await import("../../src/store/index.ts");
  const dir = await mkdtemp(join(tmpdir(), "shared-limit-"));
  const store = await openStore(dir);
  t.after(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const root = await store.execute({ op: "open" });
  assert.equal(root.kind, "room");
  const scope = root.scope;
  const fork = await store.execute({
    op: "fork",
    scope,
    id: "fork",
    expected: 0,
    cutoff: 0,
    name: "B",
  });
  assert.equal(fork.kind, "receipt");
  const child = await store.execute({ op: "open", timeline: fork.event });
  assert.equal(child.kind, "room");
  const brief = {
    intent: "A walk",
    format: "Short",
    audience: "Runners",
    constraints: "10 seconds",
  };
  const plan = await store.execute({
    op: "direct",
    scope,
    id: "brief",
    expected: 0,
    action: { kind: "brief", brief, limit: 1 },
  });
  assert.equal(plan.kind, "receipt");
  const main = await store.execute({ op: "open" });
  assert.equal(main.kind, "room");
  for (const room of [main, child])
    assert.equal(
      (
        await store.execute({
          op: "send",
          scope: room.scope,
          expected: room.cursor,
          id: room.scope.timeline,
          text: "Draft",
        })
      ).kind,
      "receipt",
    );
  const claim = await store.internal({ op: "claim", local: true, model: "fixture" });
  assert.equal(claim.kind, "claim");
  await store.internal({ op: "finish", attempt: claim.attempt, tokens: 1 });
  assert.equal((await store.internal({ op: "claim", local: true, model: "fixture" })).kind, "idle");
  const history = await store.execute({ op: "feed", scope: child.scope, after: 0 });
  assert.equal(history.kind, "feed");
  assert.ok(history.events.some((e) => e.type === "stale" && e.trigger === "budget"));
  assert.deepEqual(
    await store.execute({
      op: "send",
      scope: child.scope,
      expected: history.cursor,
      id: "extra",
      text: "More",
    }),
    { kind: "error", code: "unavailable" },
  );
});

test("11.2 implicit mentions count every recipient against the shared queue limit", async (t) => {
  const { openStore } = await import("../../src/store/index.ts");
  const dir = await mkdtemp(join(tmpdir(), "shared-queue-"));
  const store = await openStore(dir);
  t.after(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const main = await store.execute({ op: "open" });
  assert.equal(main.kind, "room");
  const fork = await store.execute({
    op: "fork",
    scope: main.scope,
    id: "fork",
    expected: 0,
    cutoff: 0,
    name: "B",
  });
  assert.equal(fork.kind, "receipt");
  const child = await store.execute({ op: "open", timeline: fork.event });
  assert.equal(child.kind, "room");
  let expected = 0;
  for (let n = 0; n < 25; n++) {
    const result = await store.execute({
      op: "send",
      scope: main.scope,
      expected,
      id: `group${n}`,
      text: "@Writer @Editor @Critic @Director @Interviewer draft",
    });
    assert.equal(result.kind, "receipt");
    expected = result.cursor;
  }
  const request = {
    op: "send" as const,
    scope: child.scope,
    expected: child.cursor,
    id: "group-child",
  };
  assert.deepEqual(
    await store.execute({ ...request, text: "@Writer @Editor @Critic @Director draft" }),
    { kind: "error", code: "unavailable" },
  );
  assert.equal(
    (await store.execute({ ...request, text: "@Writer @Editor @Critic draft" })).kind,
    "receipt",
  );
});
