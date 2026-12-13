import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listen } from "../../src/app/http.ts";
import { openApp } from "../../src/app/index.ts";
import type { Result } from "../../src/studio/contracts.ts";

test("03.1 authenticated local transport reopens the saved creator message", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "room-http-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const app = await openApp(dir);
  const transport = await listen(app);
  let firstClosed = false;
  t.after(async () => {
    if (!firstClosed) {
      await transport.close();
      await app.close();
    }
  });
  const send = async (request: unknown): Promise<Result> => {
    const response = await fetch(`${transport.origin}/api`, {
      method: "POST",
      headers: { authorization: `Bearer ${transport.token}`, "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    assert.equal(response.status, 200);
    return (await response.json()) as Result;
  };
  const room = await send({ op: "open" });
  assert.equal(room.kind, "room");
  const receipt = await send({
    op: "post",
    scope: room.scope,
    id: "http-message",
    expected: room.cursor,
    text: "Saved locally.",
  });
  assert.equal(receipt.kind, "receipt");
  await transport.close();
  await app.close();
  firstClosed = true;
  const next = await openApp(dir);
  const reopened = await listen(next);
  t.after(async () => {
    await reopened.close();
    await next.close();
  });
  const stale = await fetch(`${reopened.origin}/api`, {
    method: "POST",
    headers: { authorization: `Bearer ${transport.token}`, "content-type": "application/json" },
    body: JSON.stringify({ op: "read", scope: room.scope }),
  });
  assert.equal(stale.status, 403);
  const response = await fetch(`${reopened.origin}/api`, {
    method: "POST",
    headers: { authorization: `Bearer ${reopened.token}`, "content-type": "application/json" },
    body: JSON.stringify({ op: "read", scope: room.scope }),
  });
  assert.deepEqual(await response.json(), {
    kind: "page",
    cursor: receipt.cursor,
    messages: [
      { event: receipt.event, cursor: receipt.cursor, sender: "creator", text: "Saved locally." },
    ],
  });
});

async function isolated(t: import("node:test").TestContext) {
  const calls: unknown[] = [];
  const transport = await listen({
    async execute(request) {
      calls.push(request);
      return {
        kind: "room",
        scope: { project: "p", timeline: "t", room: "r", thread: "h" },
        cursor: 0,
      };
    },
  });
  t.after(() => transport.close());
  return { transport, calls };
}

test("03.3 private browser bootstrap issues an HttpOnly owner session", async (t) => {
  const { transport, calls } = await isolated(t);
  const response = await fetch(`${transport.origin}/bootstrap`, {
    method: "POST",
    headers: { origin: transport.origin, "content-type": "application/json" },
    body: JSON.stringify({ bootstrap: transport.bootstrap }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie") ?? "", /HttpOnly; SameSite=Strict/);
  assert.deepEqual(calls, []);
});

test("03.3 authenticated browser writes require the session and CSRF token", async (t) => {
  const { transport, calls } = await isolated(t);
  const bootstrap = await fetch(`${transport.origin}/bootstrap`, {
    method: "POST",
    headers: { origin: transport.origin, "content-type": "application/json" },
    body: JSON.stringify({ bootstrap: transport.bootstrap }),
  });
  const { csrf } = (await bootstrap.json()) as { csrf: string };
  const cookie = (bootstrap.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const response = await fetch(`${transport.origin}/api`, {
    method: "POST",
    headers: {
      origin: transport.origin,
      "content-type": "application/json",
      cookie,
      "x-csrf-token": csrf,
    },
    body: JSON.stringify({ op: "open" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ op: "open" }]);
});

function raw(
  origin: string,
  headers: string[],
  bytes = Buffer.from('{"op":"open"}'),
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(`${origin}/api`, { method: "POST", headers }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    request.on("error", reject);
    request.end(bytes);
  });
}

test("03.3 duplicate Host cannot conceal a foreign authority", async (t) => {
  const { transport, calls } = await isolated(t);
  const status = await raw(transport.origin, [
    "Host",
    new URL(transport.origin).host,
    "Host",
    "foreign.invalid",
    "Authorization",
    `Bearer ${transport.token}`,
    "Content-Type",
    "application/json",
  ]);
  assert.equal(status, 403);
  assert.deepEqual(calls, []);
});

test("03.3 missing, foreign and ambiguous credentials cannot reach the application", async (t) => {
  const { transport, calls } = await isolated(t);
  assert.equal(new URL(transport.origin).hostname, "127.0.0.1");
  const attempts: Record<string, string>[] = [
    {},
    { authorization: "Bearer wrong" },
    { authorization: `Bearer ${transport.bootstrap}` },
    { authorization: `Bearer ${transport.token}`, origin: "http://foreign.invalid" },
    { authorization: `Bearer ${transport.token}`, origin: transport.origin },
  ];
  for (const headers of attempts) {
    const response = await fetch(`${transport.origin}/api`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ op: "open" }),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { kind: "error", code: "denied" });
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
  assert.equal(
    await raw(transport.origin, [
      "Host",
      "foreign.invalid",
      "Authorization",
      `Bearer ${transport.token}`,
      "Content-Type",
      "application/json",
    ]),
    403,
  );
  assert.deepEqual(calls, []);
});

test("03.3 bootstrap is same-origin, private and single use", async (t) => {
  const { transport, calls } = await isolated(t);
  for (const origin of [undefined, "http://foreign.invalid"]) {
    const response = await fetch(`${transport.origin}/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
      body: JSON.stringify({ bootstrap: transport.bootstrap }),
    });
    assert.equal(response.status, 403);
  }
  const wrong = await fetch(`${transport.origin}/bootstrap`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: transport.origin },
    body: JSON.stringify({ bootstrap: transport.token }),
  });
  assert.equal(wrong.status, 403);
  const exchange = () =>
    fetch(`${transport.origin}/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: transport.origin },
      body: JSON.stringify({ bootstrap: transport.bootstrap }),
    });
  const first = await exchange();
  assert.equal(first.status, 200);
  assert.equal((await exchange()).status, 403);
  const visible = await first.text();
  assert.equal(visible.includes(transport.bootstrap) || visible.includes(transport.token), false);
  assert.deepEqual(calls, []);
});

test("03.3 browser reads and writes deny absent CSRF, session or origin", async (t) => {
  const { transport, calls } = await isolated(t);
  const bootstrap = await fetch(`${transport.origin}/bootstrap`, {
    method: "POST",
    headers: { origin: transport.origin, "content-type": "application/json" },
    body: JSON.stringify({ bootstrap: transport.bootstrap }),
  });
  const { csrf } = (await bootstrap.json()) as { csrf: string };
  const cookie = (bootstrap.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const attempts = [
    { origin: transport.origin, cookie },
    { origin: transport.origin, "x-csrf-token": csrf },
    { cookie, "x-csrf-token": csrf },
    { origin: "http://foreign.invalid", cookie, "x-csrf-token": csrf },
    { origin: transport.origin, cookie, "x-csrf-token": "wrong" },
  ];
  for (const headers of attempts) {
    const response = await fetch(`${transport.origin}/api`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: '{"op":"read"}',
    });
    assert.equal(response.status, 403);
  }
  assert.deepEqual(calls, []);
});

test("03.3 headless transport rejects filesystem operations and malformed JSON", async (t) => {
  const { transport, calls } = await isolated(t);
  const headers = {
    authorization: `Bearer ${transport.token}`,
    "content-type": "application/json",
  };
  const backup = await fetch(`${transport.origin}/api`, {
    method: "POST",
    headers,
    body: JSON.stringify({ op: "backup", destination: "unapproved" }),
  });
  assert.equal(backup.status, 403);
  const malformed = await fetch(`${transport.origin}/api`, { method: "POST", headers, body: "{" });
  assert.equal(malformed.status, 400);
  assert.equal(
    await raw(
      transport.origin,
      [
        "Host",
        new URL(transport.origin).host,
        "Authorization",
        `Bearer ${transport.token}`,
        "Content-Type",
        "application/json",
      ],
      Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc0, 0xaf, 0x22, 0x7d]),
    ),
    400,
  );
  assert.deepEqual(calls, []);
});

test("03.3 oversized bodies fail without forwarding partial input", async (t) => {
  const { transport, calls } = await isolated(t);
  assert.equal(
    await raw(
      transport.origin,
      [
        "Host",
        new URL(transport.origin).host,
        "Authorization",
        `Bearer ${transport.token}`,
        "Content-Type",
        "application/json",
      ],
      Buffer.alloc(262_145, 0x20),
    ),
    400,
  );
  assert.deepEqual(calls, []);
});

test("03.3 stored markup remains an inert JSON response", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "room-inert-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const app = await openApp(dir);
  const transport = await listen(app);
  t.after(async () => {
    await transport.close();
    await app.close();
  });
  const headers = {
    authorization: `Bearer ${transport.token}`,
    "content-type": "application/json",
  };
  const send = (request: unknown) =>
    fetch(`${transport.origin}/api`, { method: "POST", headers, body: JSON.stringify(request) });
  const room = (await (await send({ op: "open" })).json()) as Result;
  assert.equal(room.kind, "room");
  const text = '<script>globalThis.secret="invented-marker"</script><img src=x onerror=alert(1)>';
  assert.equal(
    (await send({ op: "post", scope: room.scope, id: "markup", expected: room.cursor, text }))
      .status,
    200,
  );
  const response = await send({ op: "read", scope: room.scope });
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    response.headers.get("content-security-policy"),
    "default-src 'none'; frame-ancestors 'none'",
  );
  const page = (await response.json()) as Result;
  assert.equal(page.kind, "page");
  assert.equal(page.messages[0]?.text, text);
});
