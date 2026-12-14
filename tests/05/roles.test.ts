import assert from "node:assert/strict";
import test from "node:test";
import { isRole, pin, roles } from "../../src/agents/index.ts";

const scope = { project: "project", timeline: "main", room: "living", thread: "root" };

test("05.2 five roles expose stable independent identities and scoped sessions", () => {
  assert.deepEqual([...roles].sort(), ["Critic", "Director", "Editor", "Interviewer", "Writer"]);
  assert.equal(new Set(roles.map((role) => pin(role, scope).id)).size, 5);
  assert.equal(new Set(roles.map((role) => pin(role, scope).session)).size, 5);
  const writer = pin("Writer", scope);
  assert.deepEqual(pin("Writer", scope), writer);
  assert.equal(
    pin("Writer", { ...scope, room: "elsewhere", thread: "other" }).session,
    writer.session,
  );
  for (const changed of [{ project: "other" }, { timeline: "fork" }]) {
    const other = pin("Writer", { ...scope, ...changed });
    assert.equal(other.id, writer.id);
    assert.notEqual(other.session, writer.session);
  }
});
test("05.2 detached names and behavior snapshots cannot rewrite pins", () => {
  assert(!isRole("Admin"));
  for (const role of roles) {
    const original = pin(role, scope);
    assert(Buffer.byteLength(original.brief) < 700);
    const copy = pin(role, scope);
    copy.persona = "renamed";
    copy.skills.length = 0;
    assert.deepEqual(pin(role, scope), original);
  }
});

test("05.2 route adjacent and parenthesized mentions without interpreting email", async () => {
  const { address } = await import("../../src/agents/address.ts");
  assert.deepEqual(address("(@Critic),@Writer test")?.recipients, ["Critic", "Writer"]);
  assert.equal(address("Hello,@Unknown"), null);
  assert.deepEqual(address("notify person@Critic")?.recipients, ["Writer"]);
});
