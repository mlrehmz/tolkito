import assert from "node:assert/strict";
import test from "node:test";
import { ownerEnvironment } from "../../src/app/environment.ts";

test("04.4 optional keyring never reads without opt-in and never overrides explicit configuration", async () => {
  const direct = { GROQ_API_KEY: "placeholder-owner-key" };
  assert.deepEqual(
    await ownerEnvironment(direct, async () => assert.fail("unexpected secret read")),
    direct,
  );
  const looked: string[] = [];
  const result = await ownerEnvironment({ ...direct, TOLKITO_KEYRING: "1" }, async (name) => {
    looked.push(name);
    return "placeholder-keyring-value";
  });
  assert.equal(result.GROQ_API_KEY, direct.GROQ_API_KEY);
  assert.equal(result.CLOUDFLARE_API_TOKEN, "placeholder-keyring-value");
  assert(!looked.includes("GROQ_API_KEY"));
  assert.equal(direct.GROQ_API_KEY, "placeholder-owner-key");
});
test("04.4 unavailable or malformed keyring values do not leak errors or poison configuration", async () => {
  const result = await ownerEnvironment({ TOLKITO_KEYRING: "1" }, async (name) => {
    if (name === "GROQ_API_KEY") throw Error("private-error");
    return "invalid\nvalue";
  });
  assert.deepEqual(result, { TOLKITO_KEYRING: "1" });
});
