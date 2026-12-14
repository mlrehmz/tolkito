import { strict as assert } from "node:assert";
import { test } from "node:test";
import { cloudTransport } from "../../src/inference/cloud.ts";

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of source) values.push(value);
  return values;
}

const env = {
  GROQ_API_KEY: "test-secret",
  CLOUDFLARE_API_TOKEN: "test-secret",
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
};
const input = () => ({
  brief: "system",
  text: "user",
  attempt: "attempt-1",
  signal: new AbortController().signal,
});
const sse = (body: string) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });
const complete =
  'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"total_tokens":12}}\n\ndata: [DONE]\n\n';

test("fixed hosts, models, authentication, bounded payload and streaming", async () => {
  const old = globalThis.fetch;
  try {
    for (const vendor of ["groq", "cloudflare"] as const) {
      let calls = 0;
      globalThis.fetch = async (url, init) => {
        calls++;
        assert.equal(
          String(url),
          vendor === "groq"
            ? "https://api.groq.com/openai/v1/chat/completions"
            : `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1/chat/completions`,
        );
        assert.equal(
          (init?.headers as Record<string, string> | undefined)?.authorization,
          "Bearer test-secret",
        );
        assert.equal(init?.redirect, "error");
        const body = JSON.parse(String(init?.body));
        assert.equal(
          body.model,
          vendor === "groq" ? "openai/gpt-oss-20b" : "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
        );
        assert.equal(body.max_tokens, 512);
        assert.equal(body.stream_options.include_usage, true);
        assert.equal(body.reasoning_format, undefined);
        if (vendor === "groq") assert.equal(body.reasoning_effort, "low");
        return sse(complete);
      };
      const provider = cloudTransport(vendor, env);
      assert.equal(calls, 0);
      assert.deepEqual(await collect(provider.stream(input())), [
        { type: "delta", text: "Hello", sequence: 1 },
        { type: "done", tokens: 12 },
      ]);
      assert.equal(calls, 1);
    }
  } finally {
    globalThis.fetch = old;
  }
});

test("ambiguous outcomes fail closed, without retry or sensitive errors", async () => {
  const old = globalThis.fetch;
  try {
    for (const body of [
      complete.replace('"total_tokens":12', '"total_tokens":-1'),
      complete.replace("data: [DONE]\n\n", ""),
      'data: {"choices":[{"delta":{"tool_calls":[]}}]}\n\n',
    ]) {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return sse(body);
      };
      await assert.rejects(
        async () => collect(cloudTransport("groq", env).stream(input())),
        /^Error: Provider outcome unknown$/,
      );
      assert.equal(calls, 1);
    }
    globalThis.fetch = async () => {
      throw Error("test-secret");
    };
    await assert.rejects(
      async () => collect(cloudTransport("groq", env).stream(input())),
      /^Error: Provider outcome unknown$/,
    );
  } finally {
    globalThis.fetch = old;
  }
});

test("invalid configuration and pre-aborted input do not dispatch", async () => {
  assert.throws(
    () => cloudTransport("cloudflare", { ...env, CLOUDFLARE_ACCOUNT_ID: "../bad" }),
    /Invalid/,
  );
  assert.throws(() => cloudTransport("groq", {}), /Invalid/);
  let calls = 0;
  const old = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      calls++;
      return sse(complete);
    };
    const i = input();
    const c = new AbortController();
    c.abort();
    i.signal = c.signal;
    await assert.rejects(async () => collect(cloudTransport("groq", env).stream(i)));
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = old;
  }
});

test("fragmented UTF-8 frames and cancellation reach transport", async () => {
  const old = globalThis.fetch;
  try {
    const bytes = new TextEncoder().encode(complete.replace("Hello", "Héllo"));
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    assert.deepEqual(await collect(cloudTransport("groq", env).stream(input())), [
      { type: "delta", text: "Héllo", sequence: 1 },
      { type: "done", tokens: 12 },
    ]);
    let seen: AbortSignal | null | undefined;
    globalThis.fetch = async (_url, init) => {
      seen = init?.signal;
      return new Response(
        new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    };
    const c = new AbortController();
    const i = input();
    i.signal = c.signal;
    const result = collect(cloudTransport("groq", env).stream(i));
    await new Promise((resolve) => setImmediate(resolve));
    c.abort();
    await assert.rejects(result, /^Error: Provider outcome unknown$/);
    assert.equal(seen, c.signal);
  } finally {
    globalThis.fetch = old;
  }
});

test("quota, authentication and model failures give safe next steps without retries", async () => {
  const old = globalThis.fetch;
  try {
    for (const [status, message] of [
      [429, /quota/],
      [401, /credentials/],
      [400, /model/],
    ] as const) {
      globalThis.fetch = async () => new Response("private upstream error", { status });
      await assert.rejects(collect(cloudTransport("groq", env).stream(input())), message);
    }
  } finally {
    globalThis.fetch = old;
  }
});

test("Groq usage on the last choice accounts for the request without displaying reasoning", async () => {
  const old = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      sse(
        'data: {"choices":[{"delta":{"content":"Hello","reasoning":null},"finish_reason":"stop"}],"x_groq":{"usage":{"total_tokens":12}}}\n\ndata: [DONE]\n\n',
      );
    assert.deepEqual(await collect(cloudTransport("groq", env).stream(input())), [
      { type: "delta", text: "Hello", sequence: 1 },
      { type: "done", tokens: 12 },
    ]);
  } finally {
    globalThis.fetch = old;
  }
});

test("04.4 Workers AI reports per-frame usage and repeats empty stop before aggregate", async () => {
  const old = globalThis.fetch;
  const frame = (
    delta: object,
    finish_reason: string | null,
    prompt_tokens: number,
    completion_tokens: number,
  ) =>
    "data: " +
    JSON.stringify({
      choices: [{ delta, finish_reason }],
      usage: { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens },
    }) +
    "\n\n";
  const start =
    frame({ content: "Hi" }, null, 20, 1) +
    frame({ content: "!" }, null, 0, 1) +
    frame({}, "stop", 0, 1) +
    frame({}, "stop", 0, 0);
  const total = frame({}, "stop", 20, 3);
  try {
    let data = start + total;
    globalThis.fetch = async () => sse(data + "data: [DONE]\n\n");
    const run = () => collect(cloudTransport("cloudflare", env).stream(input()));
    assert.deepEqual(await run(), [
      { type: "delta", sequence: 1, text: "Hi" },
      { type: "delta", sequence: 2, text: "!" },
      { type: "done", tokens: 23 },
    ]);
    for (data of [
      start,
      start + frame({ content: "late" }, "stop", 20, 3),
      start + total + frame({}, "stop", 22, 3),
    ])
      await assert.rejects(run());
  } finally {
    globalThis.fetch = old;
  }
});
