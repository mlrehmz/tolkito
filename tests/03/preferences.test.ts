import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listen } from "../../src/app/http.ts";
import { openApp } from "../../src/app/index.ts";

const settings = JSON.stringify({
  version: 1,
  project: true,
  room: true,
  draft: true,
  order: "room",
  selected: "room",
  fraction: 0.66,
  projectHeight: 98,
  theme: "system",
  face: "system-ui",
  size: 100,
  alpha: 100,
});
const legacy = JSON.parse(settings);
delete legacy.projectHeight;
const base = legacy;
const settingsV2 = JSON.stringify({ ...base, version: 2, projectWidth: 224 });
const settingsV2WithContext = JSON.stringify({
  ...JSON.parse(settingsV2),
  contextWidth: 486,
});
test("authenticated profile preferences persist without event and reject invalid data", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "layout-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = await openApp(dir);
  const server = await listen(app);
  const request = (body: unknown, authenticated = true) =>
    fetch(`${server.origin}/api`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authenticated ? { authorization: `Bearer ${server.token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  assert.equal((await request({ op: "layout", settings }, false)).status, 403);
  const before = await app.execute({ op: "open" });
  assert.deepEqual(await app.execute({ op: "layout", settings }), { kind: "layout" });
  assert.deepEqual(await app.execute({ op: "open" }), before);
  assert.deepEqual(await app.execute({ op: "layout", settings: settingsV2 }), { kind: "layout" });
  assert.deepEqual(await app.execute({ op: "layout", settings: settingsV2WithContext }), {
    kind: "layout",
  });
  const current = await app.execute({ op: "capabilities" });
  assert.equal(current.kind, "capabilities");
  assert.equal(current.settings, settingsV2WithContext);
  for (const value of [
    "no",
    "x".repeat(513),
    JSON.stringify({ ...JSON.parse(settings), unknown: true }),
    JSON.stringify({ ...JSON.parse(settings), room: false, draft: false }),
    JSON.stringify({ ...JSON.parse(settings), fraction: 100 }),
    JSON.stringify({ ...JSON.parse(settings), projectWidth: 208 }),
    JSON.stringify({ ...JSON.parse(settingsV2), projectWidth: 179 }),
    JSON.stringify({ ...JSON.parse(settingsV2), contextWidth: 319 }),
    JSON.stringify({ ...JSON.parse(settingsV2), contextWidth: 641 }),
  ]) {
    assert.deepEqual(await app.execute({ op: "layout", settings: value }), {
      kind: "error",
      code: "invalid",
    });
  }
  const caps = await app.execute({ op: "capabilities" });
  assert.equal(caps.kind, "capabilities");
  assert.equal(caps.settings, settingsV2WithContext);
  await server.close();
  await app.close();
  const reopened = await openApp(dir);
  const saved = await reopened.execute({ op: "capabilities" });
  assert.equal(saved.kind, "capabilities");
  assert.equal(saved.settings, settingsV2WithContext);
  await reopened.close();
});
