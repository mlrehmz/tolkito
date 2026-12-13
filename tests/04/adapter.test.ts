import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";
import { localProvider } from "../../src/inference/index.ts";

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of stream) values.push(value);
  return values;
}

async function endpoint(
  t: TestContext,
  handle: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
): Promise<string> {
  const server = createServer((request, response) => {
    void handle(request, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  assert(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

const input = () => ({
  brief: "Write a concise ending.",
  text: "The bus stopped.",
  attempt: "try-1",
  signal: new AbortController().signal,
});
const frame = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
const delta = (content: string) => ({ choices: [{ delta: { content }, finish_reason: null }] });
const finish = { choices: [{ delta: {}, finish_reason: "stop" }], usage: { total_tokens: 12 } };

test("04.4 local adapter serializes bounded chat and parses fragmented text and final usage", async (t) => {
  let received: unknown;
  let path: string | undefined;
  const url = await endpoint(t, async (request, response) => {
    path = request.url;
    let body = "";
    for await (const chunk of request) body += chunk;
    received = JSON.parse(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const bytes = Buffer.from(
      `${frame(delta("مرحبا"))}${frame(delta(" world"))}${frame(finish)}data: [DONE]\n\n`,
    );
    for (const byte of bytes) response.write(Buffer.from([byte]));
    response.end();
  });
  const provider = localProvider(url, "local-writer");
  assert.deepEqual(await collect(provider.stream(input())), [
    { type: "delta", text: "مرحبا", sequence: 1 },
    { type: "delta", text: " world", sequence: 2 },
    { type: "done", tokens: 12 },
  ]);
  assert.equal(provider.model, "local-writer");
  assert.equal(path, "/v1/chat/completions");
  assert.deepEqual(received, {
    model: "local-writer",
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: 512,
    messages: [
      { role: "system", content: "Write a concise ending." },
      { role: "user", content: "The bus stopped." },
    ],
  });
});

test("04.4 local adapter rejects remote destinations and oversized input before dispatch", async (t) => {
  for (const url of [
    "https://example.com",
    "http://localhost:9000",
    "http://127.0.0.1:9000/?secret=x",
    "http://user:secret@127.0.0.1:9000",
    "file:///tmp/model",
  ]) {
    assert.throws(() => localProvider(url, "writer"), /Invalid local endpoint/);
  }
  let calls = 0;
  const url = await endpoint(t, (_request, response) => {
    calls++;
    response.end();
  });
  await assert.rejects(
    collect(localProvider(url, "writer").stream({ ...input(), brief: "x".repeat(32769) })),
    /Invalid generation input/,
  );
  assert.equal(calls, 0);
});

test("04.4 malformed chunk exposes unknown outcome and preserves only observed deltas", async (t) => {
  const url = await endpoint(t, (_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `${frame(delta("Saved prefix."))}${frame({ choices: [{ delta: { content: 42 } }] })}${frame(finish)}data: [DONE]\n\n`,
    );
  });
  const stream = localProvider(url, "writer").stream(input())[Symbol.asyncIterator]();
  assert.deepEqual(await stream.next(), {
    done: false,
    value: { type: "delta", text: "Saved prefix.", sequence: 1 },
  });
  await assert.rejects(
    stream.next(),
    (error: unknown) => error instanceof Error && error.message === "Provider outcome unknown",
  );
});

test("04.4 stream loss, malformed JSON and incomplete terminal frames remain unknown", async (t) => {
  const cases = [
    frame(delta("Partial.")),
    "data: {invalid}\n\n",
    `${frame({ choices: [], usage: { total_tokens: 12 } })}data: [DONE]\n\n`,
    `${frame({ choices: [{ delta: {}, finish_reason: "stop" }] })}data: [DONE]\n\n`,
    `${frame({ choices: [], usage: { total_tokens: -1 } })}data: [DONE]\n\n`,
  ];
  for (const body of cases) {
    const url = await endpoint(t, (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(body);
    });
    await assert.rejects(
      collect(localProvider(url, "writer").stream(input())),
      /^Error: Provider outcome unknown$/,
    );
  }
});

test("04.4 cancellation prevents buffered text or terminal success and never retries", async (t) => {
  let calls = 0;
  const url = await endpoint(t, (_request, response) => {
    calls++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `${frame(delta("First."))}${frame(delta("Too late."))}${frame(finish)}data: [DONE]\n\n`,
    );
  });
  const controller = new AbortController();
  const stream = localProvider(url, "writer")
    .stream({ ...input(), signal: controller.signal })
    [Symbol.asyncIterator]();
  assert.equal((await stream.next()).value?.type, "delta");
  controller.abort("synthetic cancellation");
  await assert.rejects(stream.next(), /^Error: Provider outcome unknown$/);
  assert.equal(calls, 1);
});

test("04.4 SSE accepts CRLF and comments without losing delta boundaries", async (t) => {
  const url = await endpoint(t, (_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    response.end(
      `: keepalive\n\n${frame(delta("One."))}${frame(finish)}data: [DONE]\n\n`.replaceAll(
        "\n",
        "\r\n",
      ),
    );
  });
  assert.deepEqual(await collect(localProvider(url, "writer").stream(input())), [
    { type: "delta", text: "One.", sequence: 1 },
    { type: "done", tokens: 12 },
  ]);
});

test("04.4 unexpected content type and oversized SSE events fail without leaking raw provider text", async (t) => {
  for (const [type, body] of [
    ["text/plain", `${frame(delta("secret-synthetic"))}${frame(finish)}data: [DONE]\n\n`],
    ["text/event-stream", `${frame(delta("x".repeat(65537)))}${frame(finish)}data: [DONE]\n\n`],
  ]) {
    const url = await endpoint(t, (_request, response) => {
      response.writeHead(200, { "content-type": type });
      response.end(body);
    });
    await assert.rejects(
      collect(localProvider(url, "writer").stream(input())),
      /^Error: Provider outcome unknown$/,
    );
  }
});

test("04.4 generic hosted path refuses unselected, undisclosed, local-only and unbounded requests", async () => {
  const { hostedLedger } = await import("../../src/inference/hosted.ts");
  const ledger = hostedLedger(100);
  const reservation = {
    attempt: "request-1",
    maximum: 50,
    selected: true,
    disclosed: true,
    eligible: true,
  };
  for (const invalid of [
    { selected: false },
    { disclosed: false },
    { eligible: false },
    { maximum: Infinity },
    { maximum: -1 },
  ]) {
    assert.deepEqual(ledger.reserve({ ...reservation, ...invalid }), { kind: "denied" });
  }
  assert.deepEqual(ledger.snapshot(), { cap: 100, held: 0, spent: 0 });
});

test("04.4 hosted reservations are atomic, idempotent and hold unknown charges", async () => {
  const { hostedLedger } = await import("../../src/inference/hosted.ts");
  const ledger = hostedLedger(100);
  const reservation = {
    attempt: "request-1",
    maximum: 60,
    selected: true,
    disclosed: true,
    eligible: true,
  };
  const results = await Promise.all(
    [reservation, { ...reservation, attempt: "request-2" }].map(async (request) =>
      ledger.reserve(request),
    ),
  );
  assert.deepEqual(results, [{ kind: "reserved" }, { kind: "over-budget" }]);
  assert.deepEqual(ledger.reserve(reservation), { kind: "reserved" });
  assert.deepEqual(ledger.reserve({ ...reservation, maximum: 61 }), { kind: "conflict" });
  ledger.settle("request-1", { kind: "unknown" });
  assert.deepEqual(ledger.snapshot(), { cap: 100, held: 60, spent: 0 });
  assert.deepEqual(ledger.reserve({ ...reservation, attempt: "request-3", maximum: 41 }), {
    kind: "over-budget",
  });
});

test("04.4 confirmed hosted usage reconciles once and invalid settlement keeps liability held", async () => {
  const { hostedLedger } = await import("../../src/inference/hosted.ts");
  const ledger = hostedLedger(100);
  const reservation = {
    attempt: "request-1",
    maximum: 60,
    selected: true,
    disclosed: true,
    eligible: true,
  };
  ledger.reserve(reservation);
  assert.throws(
    () => ledger.settle("request-1", { kind: "confirmed", cost: 61 }),
    /Invalid settlement/,
  );
  assert.deepEqual(ledger.snapshot(), { cap: 100, held: 60, spent: 0 });
  ledger.settle("request-1", { kind: "unknown" });
  ledger.settle("request-1", { kind: "confirmed", cost: 25 });
  ledger.settle("request-1", { kind: "confirmed", cost: 25 });
  ledger.settle("request-1", { kind: "unknown" });
  assert.deepEqual(ledger.snapshot(), { cap: 100, held: 0, spent: 25 });
  assert.throws(
    () => ledger.settle("request-1", { kind: "confirmed", cost: 20 }),
    /Settlement conflict/,
  );
  assert.deepEqual(ledger.reserve({ ...reservation, attempt: "request-2", maximum: 75 }), {
    kind: "reserved",
  });
});

test("04.4 cancellation reaches the controlled endpoint without claiming server termination", {
  timeout: 5000,
}, async (t) => {
  let onClose = () => {};
  const closed = new Promise<void>((resolve) => {
    onClose = resolve;
  });
  const url = await endpoint(t, (_request, response) => {
    response.once("close", onClose);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(frame(delta("Partial.")));
  });
  const controller = new AbortController();
  const stream = localProvider(url, "writer")
    .stream({ ...input(), signal: controller.signal })
    [Symbol.asyncIterator]();
  assert.equal((await stream.next()).value?.type, "delta");
  const pending = stream.next();
  controller.abort();
  await assert.rejects(pending, /^Error: Provider outcome unknown$/);
  await closed;
});

test("04.4 contradictory usage, tool output and text after terminal status are malformed", async (t) => {
  for (const body of [
    `${frame(finish)}${frame({ choices: [], usage: { total_tokens: -1 } })}data: [DONE]\n\n`,
    `${frame({ choices: [{ delta: { tool_calls: [] }, finish_reason: null }] })}${frame(finish)}data: [DONE]\n\n`,
    `${frame(finish)}${frame(delta("Late."))}data: [DONE]\n\n`,
    `${frame({ choices: [{ delta: {}, finish_reason: ["stop"] }], usage: { total_tokens: 12 } })}data: [DONE]\n\n`,
  ]) {
    const url = await endpoint(t, (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(body);
    });
    await assert.rejects(
      collect(localProvider(url, "writer").stream(input())),
      /^Error: Provider outcome unknown$/,
    );
  }
});

test("04.4 split reasoning tags stay out of visible script output", async (t) => {
  const url = await endpoint(t, (_, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      ["<thi", "nk>omitted", "</th", "ink>First", " line"].map((s) => frame(delta(s))).join("") +
        frame(finish) +
        "data: [DONE]\n\n",
    );
  });
  assert.deepEqual(await collect(localProvider(url, "local").stream(input())), [
    { type: "delta", text: "First", sequence: 1 },
    { type: "delta", text: " line", sequence: 2 },
    { type: "done", tokens: 12 },
  ]);
});
