import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listen } from "../../src/app/http.ts";
import { openApp } from "../../src/app/index.ts";

test("03.2 browser and headless retries share authority, receipts and later revocation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "clients-"));
  const app = await openApp(dir);
  const server = await listen(app);
  t.after(async () => {
    await server.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { origin } = server;
  const send = (path: string, headers: Record<string, string>, body: unknown) =>
    fetch(origin + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const exchange = await send("/bootstrap", { origin }, { bootstrap: server.bootstrap });
  assert.equal(exchange.status, 200);
  const { csrf } = await exchange.json();
  const cookie = exchange.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const browser = (request: unknown) =>
    send("/api", { cookie, origin, "x-csrf-token": csrf }, request);
  const headless = (request: unknown) =>
    send("/api", { authorization: `Bearer ${server.token}` }, request);
  const { scope, cursor } = await (await browser({ op: "open" })).json();
  const post = { op: "post", scope, id: "shared", text: "Keep it quiet", expected: cursor };
  const [first, retry] = await Promise.all([browser(post), headless(post)]);
  assert.equal(first.status, 200);
  assert.equal(retry.status, 200);
  const receipt = await first.json();
  assert.deepEqual(await retry.json(), receipt);
  const deletion = await headless({
    op: "delete",
    scope,
    id: "remove",
    expected: receipt.cursor,
    event: receipt.event,
    confirm: true,
  });
  assert.equal(deletion.status, 200);
  assert.equal((await browser(post)).status, 403);
  const page = await (await browser({ op: "read", scope })).json();
  assert.deepEqual(page.messages, []);
});
