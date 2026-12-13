import assert from "node:assert/strict";
import test from "node:test";
import { revise, spoken, validScriptAction } from "../../src/scripts/index.ts";
import type { ScriptAction, ScriptView } from "../../src/scripts/types.ts";
import { f3 } from "../fixtures/edits/f3.ts";

function applied(...arguments_: Parameters<typeof revise>) {
  const result = revise(...arguments_);
  assert.ok(result, "Expected an applicable script transition");
  return result;
}

const empty = (): ScriptView => ({ history: [], proposals: [], approved: [] });
const lines = { hook: "  Écoute !\n", body: "مرحبا\nDarija", ending: "Fin.  " };
const creation: Extract<ScriptAction, { kind: "create" }> = {
  kind: "create",
  decision: "room-decision",
  lines,
  reason: "Choose the agreed Short",
};

test("08.1 create preserves exact text and source in an immutable first revision", () => {
  const before = empty();
  const view = applied(before, creation, "create-event");
  assert.deepEqual(view?.history, [
    {
      id: 1,
      parent: 0,
      lines,
      author: "creator",
      source: "room-decision",
      reason: creation.reason,
    },
  ]);
  assert.deepEqual(before, empty());
});

test("08.1 validate finite actions and reject malformed text, identities and revisions", () => {
  for (const action of [
    creation,
    { kind: "edit", base: 1, section: "hook", text: "", reason: "Clear hook" },
    { kind: "propose", base: 1, section: "body", source: "writer-message", reason: "Pacing" },
    { kind: "accept", base: 1, proposal: "p", reason: "Keep" },
    { kind: "reject", base: 1, proposal: "p", reason: "Skip" },
    { kind: "refresh", base: 2, proposal: "p", reason: "Recheck" },
    { kind: "restore", base: 2, revision: 1, reason: "Restore" },
    { kind: "approve", base: 1 },
  ])
    assert.equal(validScriptAction(action), true);
  for (const action of [
    null,
    [],
    new Date(),
    {},
    { ...creation, extra: true },
    { ...creation, reason: " " },
    { ...creation, lines: { ...lines, extra: "hidden" } },
    { ...creation, lines: { ...lines, hook: "\u0000" } },
    { ...creation, lines: { ...lines, body: "\ud800" } },
    { kind: "approve", base: 0 },
    { kind: "approve", base: 1.5 },
    { kind: "approve", base: Number.MAX_SAFE_INTEGER + 1 },
    { kind: "approve", base: 1, reason: "extra" },
    { kind: "edit", base: 1, section: "title", text: "x", reason: "Edit" },
    { kind: "propose", base: 1, section: "body", source: "", reason: "Pacing" },
    { kind: "restore", base: 1, revision: 0, reason: "Restore" },
  ])
    assert.equal(validScriptAction(action), false, JSON.stringify(action));
});

test("08.1 manual edits append consecutive revisions, preserve sources and reject stale saves", () => {
  const first = applied(empty(), creation, "create-event");
  const original = structuredClone(first);
  const edit = {
    kind: "edit",
    base: 1,
    section: "hook",
    text: "My hook",
    reason: "Creator correction",
  } as const;
  const second = applied(first, edit, "edit-event");
  assert.deepEqual(second.history[1], {
    id: 2,
    parent: 1,
    lines: { ...lines, hook: "My hook" },
    author: "creator",
    source: "edit-event",
    reason: edit.reason,
    section: "hook",
  });
  assert.deepEqual(first, original);
  assert.equal(revise(second, edit, "stale-event"), undefined);
  assert.equal(revise(second, creation, "again"), undefined);
  assert.equal(revise(empty(), edit, "missing"), undefined);
  assert.equal(revise(first, { ...edit, text: "\0" }, "invalid"), undefined);
});

function baseFour() {
  let view = applied(empty(), { ...creation, lines: f3.base }, "create");
  for (let base = 1; base < 4; base++)
    view = applied(
      view,
      {
        kind: "edit",
        base,
        section: "ending",
        text: `${f3.base.ending}${base}`,
        reason: "Refine ending",
      },
      `edit-${base}`,
    );
  return view;
}
test("08.2 F3 preserves stale variants and refreshes only an untouched section with fresh attribution", () => {
  let view = baseFour();
  const propose = {
    kind: "propose",
    base: 4,
    section: "hook",
    source: f3.writer.source,
    reason: "Writer hook",
  } as const;
  view = applied(view, propose, "writer-proposal", f3.writer);
  assert.deepEqual(view.proposals[0], {
    id: "writer-proposal",
    base: 4,
    section: "hook",
    text: f3.writer.text,
    author: "Writer",
    source: f3.writer.source,
    reason: "Writer hook",
    status: "pending",
  });
  view = applied(
    view,
    { kind: "edit", base: 4, section: "hook", text: f3.human, reason: "My opening" },
    "human-edit",
  );
  // A completed old-base response is retained as a historical proposal only.
  view = applied(
    view,
    { ...propose, section: "body", source: f3.editor.source, reason: "Pacing" },
    "editor-proposal",
    f3.editor,
  );
  assert.equal(
    revise(
      view,
      { kind: "accept", base: 5, proposal: "writer-proposal", reason: "Keep" },
      "bad-accept",
    ),
    undefined,
  );
  assert.equal(
    revise(
      view,
      { kind: "refresh", base: 5, proposal: "writer-proposal", reason: "Carry" },
      "bad-refresh",
    ),
    undefined,
  );
  const old = structuredClone(view);
  view = applied(
    view,
    { kind: "refresh", base: 5, proposal: "editor-proposal", reason: "Review current pacing" },
    "fresh-editor",
  );
  assert.equal(view.proposals[1]?.status, "replaced");
  assert.deepEqual(view.proposals[2], {
    ...old.proposals[1],
    id: "fresh-editor",
    base: 5,
    from: "editor-proposal",
    reason: "Review current pacing",
  });
  assert.deepEqual(old.history[3]?.lines, { ...f3.base, ending: `${f3.base.ending}3` });
  assert.equal(view.history.at(-1)?.lines.hook, f3.human);
  assert.equal(
    revise(
      view,
      { kind: "accept", base: 4, proposal: "fresh-editor", reason: "Old tab" },
      "old-tab",
    ),
    undefined,
  );
});

test("08.3 accept once with proposal attribution, reject stale proposals and restore as a new revision", () => {
  let view = baseFour();
  view = applied(
    view,
    { kind: "propose", base: 4, section: "body", source: f3.editor.source, reason: "Pacing" },
    "p",
    f3.editor,
  );
  const before = structuredClone(view);
  view = applied(
    view,
    { kind: "accept", base: 4, proposal: "p", reason: "Keep pacing" },
    "accept-event",
  );
  assert.deepEqual(view.history[4], {
    id: 5,
    parent: 4,
    lines: { ...before.history[3]?.lines, body: f3.editor.text },
    author: "Editor",
    source: f3.editor.source,
    reason: "Keep pacing",
    section: "body",
  });
  assert.equal(view.proposals[0]?.status, "accepted");
  assert.deepEqual(before.proposals[0]?.status, "pending");
  assert.equal(
    revise(view, { kind: "accept", base: 5, proposal: "p", reason: "Duplicate" }, "duplicate"),
    undefined,
  );
  view = applied(
    view,
    { kind: "propose", base: 4, section: "hook", source: f3.writer.source, reason: "Alternative" },
    "old",
    f3.writer,
  );
  view = applied(
    view,
    { kind: "reject", base: 4, proposal: "old", reason: "Reject obsolete" },
    "reject",
  );
  assert.equal(view.proposals[1]?.status, "rejected");
  assert.match(JSON.stringify(view.proposals[1]), /Reject obsolete/);
  assert.equal(
    revise(view, { kind: "reject", base: 5, proposal: "old", reason: "Again" }, "again"),
    undefined,
  );
  const restored = applied(
    view,
    { kind: "restore", base: 5, revision: 2, reason: "Return to earlier wording" },
    "restore-event",
  );
  assert.deepEqual(restored.history[5], {
    id: 6,
    parent: 5,
    lines: view.history[1]?.lines,
    author: "creator",
    source: "restore-event",
    reason: "Return to earlier wording",
    restored: 2,
  });
  assert.equal(
    revise(restored, { kind: "restore", base: 5, revision: 2, reason: "Stale restore" }, "stale"),
    undefined,
  );
  assert.equal(
    revise(restored, { kind: "restore", base: 6, revision: 42, reason: "Missing" }, "missing"),
    undefined,
  );
});

test("08.5 approved export joins exact spoken sections and remains bound to the chosen revision", () => {
  const first = applied(empty(), creation, "create");
  assert.equal(spoken(first, 1), undefined);
  const approved = applied(first, { kind: "approve", base: 1 }, "approval");
  assert.equal(spoken(approved, 1), `${lines.hook}\n${lines.body}\n${lines.ending}`);
  assert.deepEqual(first.approved, []);
  const edited = applied(
    approved,
    { kind: "edit", base: 1, section: "hook", text: "Hidden newer draft", reason: "Draft" },
    "edit",
  );
  assert.equal(spoken(edited, 2), undefined);
  assert.equal(spoken(edited, 1), `${lines.hook}\n${lines.body}\n${lines.ending}`);
  assert.equal(revise(edited, { kind: "approve", base: 1 }, "stale-approval"), undefined);
  assert.equal(spoken(edited, 999), undefined);
  assert.equal(spoken({ ...edited, approved: [999] }, 999), undefined);
  assert.deepEqual(revise(approved, { kind: "approve", base: 1 }, "repeat")?.approved, [1]);
});

test("08.2 a reviewed proposal cannot survive another edit and edit-away-and-back remains touched", () => {
  let view = baseFour();
  const proposal = {
    kind: "propose",
    base: 4,
    section: "body",
    source: f3.editor.source,
    reason: "Pacing",
  } as const;
  assert.equal(revise(view, proposal, "missing-origin"), undefined);
  assert.equal(revise(view, proposal, "wrong-author", { author: "Critic", text: "No" }), undefined);
  assert.equal(revise(view, proposal, "empty-origin", { author: "Editor", text: " " }), undefined);
  assert.equal(revise(view, { ...proposal, base: 99 }, "future", f3.editor), undefined);
  view = applied(view, proposal, "p", f3.editor);
  assert.equal(revise(view, proposal, "p", f3.editor), undefined);
  view = applied(
    view,
    { kind: "edit", base: 4, section: "hook", text: f3.human, reason: "Opening" },
    "edit",
  );
  view = applied(
    view,
    { kind: "refresh", base: 5, proposal: "p", reason: "Carry pacing" },
    "fresh",
  );
  view = applied(
    view,
    { kind: "edit", base: 5, section: "ending", text: "New ending", reason: "Ending" },
    "edit2",
  );
  assert.equal(
    revise(
      view,
      { kind: "accept", base: 6, proposal: "fresh", reason: "Outdated" },
      "stale-accept",
    ),
    undefined,
  );
  view = applied(
    view,
    { kind: "edit", base: 6, section: "body", text: "Temporary", reason: "Try" },
    "edit3",
  );
  view = applied(
    view,
    { kind: "edit", base: 7, section: "body", text: f3.base.body, reason: "Undo" },
    "edit4",
  );
  assert.equal(
    revise(
      view,
      { kind: "refresh", base: 8, proposal: "fresh", reason: "Looks same" },
      "bad-refresh",
    ),
    undefined,
  );
  assert.equal(
    revise(view, { kind: "refresh", base: 8, proposal: "p", reason: "Replaced" }, "bad-old"),
    undefined,
  );
});
