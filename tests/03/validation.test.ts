import assert from "node:assert/strict";
import test from "node:test";
import { parseRequest } from "../../src/studio/validation.ts";

const scope = { project: "film", timeline: "main", room: "room", thread: "initial" };
const post = { op: "post", scope, id: "one", text: "First", expected: 0 };
test("03.1 preserve the exact creator message and scope", () => {
  assert.deepEqual(parseRequest(post), post);
});
test("03.2 reject forged authority fields on commands and scope", () => {
  assert.equal(parseRequest({ ...post, sender: "admin" }), null);
  assert.equal(parseRequest({ ...post, scope: { ...scope, role: "creator" } }), null);
});
test("03.2 reject oversized UTF-8 text, malformed Unicode, empty content and invalid revisions", () => {
  for (const text of [" ", "\ud800", "🚍".repeat(8193)])
    assert.equal(parseRequest({ ...post, text }), null);
  for (const expected of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(parseRequest({ ...post, expected }), null);
});
test("03.4 pagination bounds are enforced before the worker queue", () => {
  const read = { op: "read", scope, limit: 1, before: 4 };
  assert.deepEqual(parseRequest(read), read);
  for (const limit of [0, 1.5, 101, null]) assert.equal(parseRequest({ ...read, limit }), null);
  assert.equal(parseRequest({ ...read, before: -1 }), null);
  assert.equal(parseRequest({ ...read, caller: "admin" }), null);
});
test("03.5 an event deletion requires explicit confirmation at a revision", () => {
  const request = { op: "delete", scope, id: "remove", expected: 1, event: "event", confirm: true };
  assert.deepEqual(parseRequest(request), request);
  for (const confirm of [false, undefined, 1, "true"])
    assert.equal(parseRequest({ ...request, confirm }), null);
});
test("03.5 backup requires an explicit absolute destination", () => {
  const request = { op: "backup", destination: "/tmp/example" };
  assert.deepEqual(parseRequest(request), request);
  for (const destination of ["", "relative", "/bad\0name"])
    assert.equal(parseRequest({ ...request, destination }), null);
});
test("03.2 reordered scope fields have one stable command representation", () => {
  const { thread, room, timeline, project } = scope;
  assert.equal(
    JSON.stringify(parseRequest({ ...post, scope: { thread, room, timeline, project } })),
    JSON.stringify(parseRequest(post)),
  );
});
test("03.2 refuse embedded NUL before SQLite can truncate a message", () => {
  assert.equal(parseRequest({ ...post, text: "before\0after" }), null);
});
