import assert from "node:assert/strict";
import test from "node:test";
import { listen } from "../../src/app/http.ts";
import type { FeedEvent } from "../../src/studio/contracts.ts";

const scope = { project: "p", timeline: "t", room: "r", thread: "h" };

function headers(transport: { token: string }): Record<string, string> {
  return { authorization: `Bearer ${transport.token}`, "content-type": "application/json" };
}

async function frame(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  let result = "";
  while (!result.endsWith("\n\n")) {
    const chunk = await reader.read();
    if (chunk.done) break;
    result += new TextDecoder().decode(chunk.value);
  }
  return result;
}

test("04.3 scoped SSE replays committed events across a snapshot gap", async (t) => {
  const calls: unknown[] = [];
  const transport = await listen({
    async execute(request) {
      calls.push(request);
      return {
        kind: "feed",
        cursor: 2,
        events: [{ cursor: 2, event: "e2", type: "text", text: "Committed after snapshot." }],
      };
    },
  });
  t.after(() => transport.close());
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(`${transport.origin}/feed`, {
    method: "POST",
    headers: { authorization: `Bearer ${transport.token}`, "content-type": "application/json" },
    body: JSON.stringify({ scope, after: 1 }),
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const chunk = await response.body?.getReader().read();
  assert.equal(
    new TextDecoder().decode(chunk?.value),
    'id: 2\ndata: {"cursor":2,"event":"e2","type":"text","text":"Committed after snapshot."}\n\n',
  );
  assert.deepEqual(calls[0], { op: "feed", scope, after: 1 });
});

test("04.3 a reloaded browser recovers volatile CSRF only with its same-origin session", async (t) => {
  const transport = await listen({
    async execute() {
      return { kind: "error", code: "invalid" };
    },
  });
  t.after(() => transport.close());
  const bootstrap = await fetch(`${transport.origin}/bootstrap`, {
    method: "POST",
    headers: { origin: transport.origin, "content-type": "application/json" },
    body: JSON.stringify({ bootstrap: transport.bootstrap }),
  });
  const cookie = bootstrap.headers.get("set-cookie")?.split(";")[0] ?? "";
  const original = await bootstrap.json();
  const resume = (headers: Record<string, string>) =>
    fetch(`${transport.origin}/session`, {
      method: "POST",
      headers,
    });
  const resumed = await resume({ origin: transport.origin, cookie });
  assert.equal(resumed.status, 200);
  assert.deepEqual(await resumed.json(), original);
  for (const headers of [
    { cookie },
    { origin: transport.origin },
    { origin: "http://foreign.invalid", cookie },
  ])
    assert.equal((await resume(headers)).status, 403);
  transport.revoke();
  assert.equal((await resume({ origin: transport.origin, cookie })).status, 403);
});

test("04.3 the same-origin room shell has no credential-bearing URL or active inline content", async (t) => {
  const transport = await listen({
    async execute() {
      return { kind: "error", code: "invalid" };
    },
  });
  t.after(() => transport.close());
  const response = await fetch(transport.origin);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  const text = await response.text();
  assert.equal(text.includes(transport.token) || text.includes(transport.bootstrap), false);
  assert.match(text, /src="\/room.js"/);
  assert.equal((await fetch(`${transport.origin}/room.css`)).status, 200);
  for (const path of [
    "/?bootstrap=secret",
    "/room.js?token=secret",
    "/src/app/http.ts",
    "/Vault/MEMORY.md",
  ])
    assert.equal((await fetch(`${transport.origin}${path}`)).status, 404);
});

test("04.3 reconnect starts after the last applied event and leaves application work running", async (t) => {
  const events: FeedEvent[] = [{ cursor: 2, event: "e2", type: "text", text: "First batch." }];
  const transport = await listen({
    async execute(input) {
      const request = input as { after: number };
      return {
        kind: "feed",
        cursor: 3,
        events: events.filter((event) => event.cursor > request.after),
      };
    },
  });
  t.after(() => transport.close());
  const connect = (after: number, signal: AbortSignal) =>
    fetch(`${transport.origin}/feed`, {
      method: "POST",
      headers: headers(transport),
      body: JSON.stringify({ scope, after }),
      signal,
    });
  const first = new AbortController();
  const response = await connect(1, first.signal);
  const reader = response.body?.getReader();
  assert.ok(reader);
  assert.equal(
    await frame(reader),
    'id: 2\ndata: {"cursor":2,"event":"e2","type":"text","text":"First batch."}\n\n',
  );
  first.abort();
  events.push({ cursor: 3, event: "e3", type: "text", text: "While disconnected." });
  const second = new AbortController();
  t.after(() => second.abort());
  const resumed = (await connect(2, second.signal)).body?.getReader();
  assert.ok(resumed);
  assert.equal(
    await frame(resumed),
    'id: 3\ndata: {"cursor":3,"event":"e3","type":"text","text":"While disconnected."}\n\n',
  );
});

test("04.3 invalid and unauthorized feeds fail before opening an event stream", async (t) => {
  const transport = await listen({
    async execute(input) {
      const request = input as { after: number; scope: typeof scope };
      return { kind: "error", code: request.scope.project === "forbidden" ? "denied" : "conflict" };
    },
  });
  t.after(() => transport.close());
  const send = (body: unknown, supplied = headers(transport)) =>
    fetch(`${transport.origin}/feed`, {
      method: "POST",
      headers: supplied,
      body: JSON.stringify(body),
    });
  assert.equal(
    (await send({ scope, after: 0 }, { "content-type": "application/json" })).status,
    403,
  );
  assert.equal(
    (await send({ scope, after: 0 }, { ...headers(transport), origin: transport.origin })).status,
    403,
  );
  for (const after of [-1, 1.5, "0", null])
    assert.equal((await send({ scope, after })).status, 400);
  assert.equal((await send({ scope, after: 99 })).status, 409);
  const denied = await send({ scope: { ...scope, project: "forbidden" }, after: 0 });
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { kind: "error", code: "denied" });
});

test("04.3 revocation closes an open feed and invalidates all credentials", async (t) => {
  const transport = await listen({
    async execute() {
      return { kind: "feed", cursor: 0, events: [] };
    },
  });
  t.after(() => transport.close());
  const response = await fetch(`${transport.origin}/feed`, {
    method: "POST",
    headers: headers(transport),
    body: JSON.stringify({ scope, after: 0 }),
  });
  const reader = response.body?.getReader();
  assert.ok(reader);
  transport.revoke();
  assert.equal((await reader.read()).done, true);
  assert.equal(
    (
      await fetch(`${transport.origin}/api`, {
        method: "POST",
        headers: headers(transport),
        body: '{"op":"open"}',
      })
    ).status,
    403,
  );
});

test("04.3 revocation while obtaining the first page denies the pending subscription", async (t) => {
  let started!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const transport = await listen({
    async execute() {
      started();
      await gate;
      return { kind: "feed", cursor: 0, events: [] };
    },
  });
  t.after(() => transport.close());
  const response = fetch(`${transport.origin}/feed`, {
    method: "POST",
    headers: headers(transport),
    body: JSON.stringify({ scope, after: 0 }),
  });
  await entered;
  transport.revoke();
  release();
  assert.equal((await response).status, 403);
});

test("04.3 revoked scoped access terminates replay without disclosing later content", async (t) => {
  let denied = false;
  const transport = await listen({
    async execute() {
      if (denied) return { kind: "error", code: "denied" };
      denied = true;
      return {
        kind: "feed",
        cursor: 1,
        events: [{ cursor: 1, event: "e1", type: "text", text: "Allowed." }],
      };
    },
  });
  t.after(() => transport.close());
  const response = await fetch(`${transport.origin}/feed`, {
    method: "POST",
    headers: headers(transport),
    body: JSON.stringify({ scope, after: 0 }),
  });
  assert.equal(
    await response.text(),
    'id: 1\ndata: {"cursor":1,"event":"e1","type":"text","text":"Allowed."}\n\nevent: error\ndata: {"kind":"error","code":"denied"}\n\n',
  );
});

test("04.3 subscription bounds preserve a separate command path", async (t) => {
  const transport = await listen({
    async execute(input) {
      if ((input as { op: string }).op === "feed") return { kind: "feed", cursor: 0, events: [] };
      return { kind: "receipt", cursor: 1, event: "stop-receipt" };
    },
  });
  t.after(() => transport.close());
  const controllers: AbortController[] = [];
  t.after(() => {
    for (const controller of controllers) controller.abort();
  });
  for (let index = 0; index < 8; index++) {
    const controller = new AbortController();
    controllers.push(controller);
    assert.equal(
      (
        await fetch(`${transport.origin}/feed`, {
          method: "POST",
          headers: headers(transport),
          body: JSON.stringify({ scope, after: 0 }),
          signal: controller.signal,
        })
      ).status,
      200,
    );
  }
  assert.equal(
    (
      await fetch(`${transport.origin}/feed`, {
        method: "POST",
        headers: headers(transport),
        body: JSON.stringify({ scope, after: 0 }),
      })
    ).status,
    503,
  );
  const control = await fetch(`${transport.origin}/api`, {
    method: "POST",
    headers: headers(transport),
    body: JSON.stringify({ op: "stop", scope, task: "writer" }),
  });
  assert.equal(control.status, 200);
  assert.deepEqual(await control.json(), { kind: "receipt", cursor: 1, event: "stop-receipt" });
});

test("04.3 oversized application pages fail before buffering an SSE response", async (t) => {
  let events: FeedEvent[] = Array.from({ length: 65 }, (_, index) => ({
    cursor: index + 1,
    event: `e${index}`,
    type: "text",
    text: "Bounded fixture.",
  }));
  const transport = await listen({
    async execute() {
      return { kind: "feed", cursor: 65, events };
    },
  });
  t.after(() => transport.close());
  const connect = () =>
    fetch(`${transport.origin}/feed`, {
      method: "POST",
      headers: headers(transport),
      body: JSON.stringify({ scope, after: 0 }),
    });
  assert.equal((await connect()).status, 503);
  events = [{ cursor: 1, event: "oversized", type: "text", text: "x".repeat(262_145) }];
  const response = await connect();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { kind: "error", code: "unavailable" });
});
