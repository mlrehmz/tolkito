import assert from "node:assert/strict";
import test from "node:test";
import { probe } from "../../labs/providers/client.ts";

const env = {
  GROQ_API_KEY: "test",
  CLOUDFLARE_API_TOKEN: "test",
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
};
const success = () => Response.json({ choices: [{ message: { content: "Formal." } }] });
test("02.2 synthetic probe sends only scoped evidence to Groq", async () => {
  const result = await probe(env, "auto", async (url, options) => {
    assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
    assert.match(String(options?.body), /ending must remain formal/);
    assert.doesNotMatch(String(options?.body), /FOREIGN_MARKER|funny/);
    return success();
  });
  assert.equal(result.matched, true);
});
test("02.2 quota switches once to Workers AI", async () => {
  const calls: string[] = [];
  const result = await probe(env, "auto", async (url) => {
    calls.push(String(url));
    return calls.length === 1 ? new Response(null, { status: 429 }) : success();
  });
  assert.equal(calls.length, 2);
  assert.equal(
    calls[1],
    `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1/chat/completions`,
  );
  assert.equal(result.provider, "cloudflare");
  assert.equal(result.matched, true);
});
test("02.2 explicit selection and authorization failures never reroute", async () => {
  for (const [mode, status] of [
    ["groq", 429],
    ["auto", 403],
    ["cloudflare", 503],
  ] as const) {
    const result = await probe(env, mode, async () => new Response(null, { status }));
    assert.equal(result.attempts.length, 1);
    assert.equal(result.matched, false);
  }
});
test("02.2 missing account refuses transport", async () => {
  await assert.rejects(
    probe({ ...env, CLOUDFLARE_ACCOUNT_ID: "" }, "cloudflare", async () => assert.fail()),
    /configuration/,
  );
});

test("02.2 one-word probes bound total output even if both providers fail", async () => {
  const limits: number[] = [];
  const result = await probe(env, "auto", async (_, options) => {
    limits.push(JSON.parse(String(options?.body)).max_tokens);
    return new Response(null, { status: 503 });
  });
  assert.deepEqual(limits, [128, 8]);
  assert.equal(result.matched, false);
});
