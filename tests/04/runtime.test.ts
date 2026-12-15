import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cloudTransport } from "../../src/inference/cloud.ts";
import { openInference } from "../../src/inference/runtime.ts";

const env = { GROQ_API_KEY: "fixture-secret", TOLKITO_FREE_ONLY: "1" };
function profile(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), "inference-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("04.4 runtime rejects public or linked profile storage before writing settings", (t) => {
  const root = profile(t);
  const options = { env: {}, approve: async () => false };
  const publicDir = join(root, "public");
  const first = openInference(publicDir, options);
  first.close();
  rmSync(join(publicDir, "inference.sqlite"));
  chmodSync(publicDir, 0o755);
  assert.throws(() => openInference(publicDir, options), /private|storage/i);
  assert.equal(existsSync(join(publicDir, "inference.sqlite")), false);
  const linked = join(root, "linked");
  symlinkSync(publicDir, linked);
  assert.throws(() => openInference(linked, options), /private|storage/i);
  const external = join(root, "external");
  writeFileSync(external, "unchanged", { mode: 0o600 });
  const settingsDir = join(root, "settings");
  const settings = openInference(settingsDir, options);
  settings.close();
  rmSync(join(settingsDir, "inference.sqlite"));
  symlinkSync(external, join(settingsDir, "inference.sqlite"));
  assert.throws(() => openInference(settingsDir, options), /private|storage/i);
  assert.equal(readFileSync(external, "utf8"), "unchanged");
});

test("04.4 app acquires its profile lease before opening runtime and recovery creates no settings", async (t) => {
  const { openApp } = await import("../../src/app/index.ts");
  const dir = profile(t);
  const owner = await openApp(dir);
  const backup = join(dir, "recovery");
  let opened = 0;
  try {
    await assert.rejects(
      openApp(dir, undefined, undefined, () => {
        opened++;
        return openInference(dir, { env: {}, approve: async () => false });
      }),
    );
    assert.equal(opened, 0, "A losing owner never opens inference storage");
    assert.equal(existsSync(join(dir, "inference.sqlite")), false);
    assert.equal((await owner.execute({ op: "backup", destination: backup })).kind, "backup");
  } finally {
    await owner.close();
  }
  let runtime: ReturnType<typeof openInference> | undefined;
  const recovery = await openApp(backup, undefined, undefined, (readOnly) => {
    assert.equal(readOnly, true);
    runtime = openInference(backup, { env, approve: async () => false, readOnly });
    return runtime;
  });
  try {
    assert(runtime);
    assert.equal(existsSync(join(backup, "inference.sqlite")), false);
    const result = await recovery.inference?.({ action: "select", provider: "manual", model: "" });
    assert.match(result?.error ?? "", /read.only/i);
    assert.equal(existsSync(join(backup, "inference.sqlite")), false);
  } finally {
    await recovery.close();
  }
  assert.throws(() => runtime?.view(), /closed|not open/i);
});

test("04.4 recovery reads durable selection without opening a writer or changing its settings file", async (t) => {
  const dir = profile(t);
  const first = openInference(dir, { env, approve: async () => false });
  await first.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
  first.close();
  const path = join(dir, "inference.sqlite");
  const before = readFileSync(path);
  const recovered = openInference(dir, { env, approve: async () => false, readOnly: true });
  try {
    assert.equal(recovered.view().active.model, "openai/gpt-oss-20b");
    assert.equal(recovered.provider, undefined);
    assert.match(
      (await recovered.execute({ action: "select", provider: "manual", model: "" })).error ?? "",
      /read.only/i,
    );
  } finally {
    recovered.close();
  }
  assert.deepEqual(readFileSync(path), before);
});

test("04.4 provider selection persists without credentials or automatic catalog requests", async (t) => {
  const dir = profile(t);
  const options = {
    env,
    approve: async () => true,
    fetch: async () => assert.fail("unexpected request"),
  };
  const first = openInference(dir, options);
  assert.equal(first.view().active.provider, "manual");
  const selection = await first.execute({
    action: "select",
    provider: "groq",
    model: "openai/gpt-oss-20b",
  });
  assert.equal(selection.active.provider, "groq");
  assert.doesNotMatch(JSON.stringify(selection), /fixture-secret/);
  first.close();
  const second = openInference(dir, options);
  assert.equal(second.view().active.model, "openai/gpt-oss-20b");
  second.close();
});

test("04.4 authenticated catalog refresh distinguishes account listing from smoke verification", async (t) => {
  const runtime = openInference(profile(t), {
    env,
    approve: async () => true,
    fetch: async (url, init) => {
      assert.equal(String(url), "https://api.groq.com/openai/v1/models");
      assert.equal(init?.method, "GET");
      return Response.json({
        data: [
          { id: "llama-3.3-70b-versatile", active: true },
          { id: "whisper-large-v3", active: true },
        ],
      });
    },
  });
  const view = await runtime.execute({ action: "refresh", provider: "groq" });
  const models = view.providers.find((p) => p.id === "groq")?.models;
  assert.equal(models?.[0]?.verification, "catalog");
  assert.equal(models?.find((m) => m.id === "whisper-large-v3")?.available, false);
  runtime.close();
});

test("04.4 an in-flight catalog cannot overlap writer selection or another refresh", async (t) => {
  let finish: ((response: Response) => void) | undefined;
  const runtime = openInference(profile(t), {
    env,
    approve: async () => false,
    fetch: async () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  });
  const refresh = runtime.execute({ action: "refresh", provider: "groq" });
  assert(finish);
  try {
    const blocked = await runtime.execute({
      action: "select",
      provider: "groq",
      model: "openai/gpt-oss-20b",
    });
    assert.match(blocked.error ?? "", /Wait|catalog/i);
    assert.equal(blocked.active.provider, "manual");
    assert.match(
      (await runtime.execute({ action: "refresh", provider: "groq" })).error ?? "",
      /Wait|catalog/i,
    );
  } finally {
    finish(Response.json({ data: [{ id: "openai/gpt-oss-20b" }] }));
    await refresh;
    runtime.close();
  }
});

test("04.4 a refreshed catalog retains an omitted active model with its unavailable reason", async (t) => {
  const runtime = openInference(profile(t), {
    env,
    approve: async () => false,
    fetch: async () => Response.json({ data: [{ id: "another-writer" }] }),
  });
  try {
    await runtime.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
    const refreshed = await runtime.execute({ action: "refresh", provider: "groq" });
    assert.equal(refreshed.active.model, "openai/gpt-oss-20b");
    const active = refreshed.providers
      .find((provider) => provider.id === "groq")
      ?.models.find((entry) => entry.id === refreshed.active.model);
    assert(
      active,
      "Settings must keep the actual selection visible even when the catalog omits it",
    );
    assert.equal(active.available, false);
    assert.match(active.reason ?? "", /not listed|no longer listed/i);
    assert.equal(runtime.provider?.model, "openai/gpt-oss-20b");
  } finally {
    runtime.close();
  }
});

test("04.4 missing credentials, unlisted selection and provider failures never reroute", async (t) => {
  const runtime = openInference(profile(t), {
    env: {},
    approve: async () => true,
    fetch: async () => assert.fail(),
  });
  assert.match(
    (await runtime.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" }))
      .error ?? "",
    /GROQ_API_KEY/,
  );
  assert.equal(runtime.view().active.provider, "manual");
  assert.match(
    (await runtime.execute({ action: "select", provider: "local", model: "unknown" })).error ?? "",
    /configured/,
  );
  runtime.close();
});

const complete =
  'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"total_tokens":12}}\n\ndata: [DONE]\n\n';
async function send(runtime: ReturnType<typeof openInference>, attempt: string) {
  assert(runtime.provider);
  const parts = [];
  for await (const part of runtime.provider.stream({
    brief: "system",
    text: "hello",
    attempt,
    signal: new AbortController().signal,
  }))
    parts.push(part);
  return parts;
}

test("04.4 reusable hosted requests require individual approval and preserve allowance across restart", async (t) => {
  const dir = profile(t);
  let approvals = 0;
  let requests = 0;
  const options = {
    env: { ...env, TOLKITO_REQUEST_LIMIT: "2" },
    approve: async () => {
      approvals++;
      return true;
    },
    fetch: async () => {
      requests++;
      return new Response(complete, { headers: { "content-type": "text/event-stream" } });
    },
  };
  let runtime = openInference(dir, options);
  await runtime.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
  assert.equal((await send(runtime, "first")).at(-1)?.type, "done");
  runtime.close();
  runtime = openInference(dir, options);
  assert.equal((await send(runtime, "second")).at(-1)?.type, "done");
  await assert.rejects(send(runtime, "third"), /allowance/);
  assert.equal(approvals, 2);
  assert.equal(requests, 2);
  assert.equal(runtime.view().runtime.used, 2);
  runtime.close();
});

test("04.4 status reports confirmed token totals and unresolved requests across restart", async (t) => {
  const dir = profile(t);
  const runtime = openInference(dir, {
    env,
    approve: async () => true,
    fetch: async () => new Response(complete, { headers: { "content-type": "text/event-stream" } }),
  });
  await runtime.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
  await send(runtime, "first");
  await send(runtime, "second");
  assert.equal(runtime.view().runtime.confirmedTokens, 24);
  assert.equal(runtime.view().runtime.unknownRequests, 0);
  runtime.close();
  const reopened = openInference(dir, { env, approve: async () => false });
  assert.equal(reopened.view().runtime.confirmedTokens, 24);
  assert.equal(reopened.view().runtime.unknownRequests, 0);
  reopened.close();
});

test("04.4 Groq peer tool transport is typed and accepted as a tool-only completion", async (t) => {
  const dir = profile(t);
  let payload: Record<string, unknown> | undefined;
  const runtime = openInference(dir, {
    env,
    approve: async () => true,
    fetch: async (_url, init) => {
      payload = JSON.parse(String(init?.body));
      const frames = [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "consult_peer", arguments: '{"role":' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, function: { arguments: '"Critic","question":"Spot the risk"}' } },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        { choices: [], usage: { total_tokens: 12 } },
      ];
      return new Response(
        `${frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  try {
    await runtime.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
    const provider = runtime.provider;
    assert(provider);
    assert.equal(provider.peerTools, true);
    const parts = [];
    for await (const part of provider.stream({
      brief: "system",
      text: "draft",
      attempt: "peer-1",
      signal: new AbortController().signal,
      maxOutput: 1024,
      peerTool: { roles: ["Critic", "Editor"], required: true },
    }))
      parts.push(part);
    assert.deepEqual(payload?.tools, [
      {
        type: "function",
        function: {
          name: "consult_peer",
          description: "Ask one available peer for advice on the current draft.",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["role", "question"],
            properties: {
              role: { type: "string", enum: ["Critic", "Editor"] },
              question: { type: "string", minLength: 1, maxLength: 512 },
            },
          },
        },
      },
    ]);
    assert.deepEqual(payload?.tool_choice, "required");
    assert.equal(payload?.max_tokens, 1024);
    assert.deepEqual(parts, [
      {
        type: "done",
        tokens: 12,
        peerAction: { role: "Critic", question: "Spot the risk" },
      },
    ]);
  } finally {
    runtime.close();
  }
});

test("04.4 optional peer tool permits a normal visible completion", async () => {
  const provider = cloudTransport(
    "groq",
    env,
    undefined,
    async () =>
      new Response(
        'data: {"choices":[{"delta":{"content":"Regular reply"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"total_tokens":12}}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  const parts = [];
  for await (const part of provider.stream({
    brief: "system",
    text: "draft",
    attempt: "optional-peer",
    signal: new AbortController().signal,
    peerTool: { roles: ["Critic"] },
  }))
    parts.push(part);
  assert.deepEqual(parts, [
    { type: "delta", text: "Regular reply", sequence: 1 },
    { type: "done", tokens: 12 },
  ]);
});

test("04.4 unknown hosted usage survives restart and explicit resolution never refunds the allowance", async (t) => {
  const dir = profile(t);
  let requests = 0;
  const options = {
    env,
    approve: async () => true,
    fetch: async () => {
      requests++;
      throw Error("fixture-secret");
    },
  };
  let runtime = openInference(dir, options);
  await runtime.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
  await assert.rejects(send(runtime, "interrupted"), /unknown/);
  runtime.close();
  runtime = openInference(dir, options);
  await assert.rejects(send(runtime, "second"), /resolve/);
  assert.equal(requests, 1);
  assert.equal(runtime.view().runtime.pending?.attempt, "interrupted");
  assert.equal(runtime.view().runtime.unknownRequests, 1);
  assert.equal(runtime.view().runtime.confirmedTokens, 0);
  assert.doesNotMatch(JSON.stringify(runtime.view()), /fixture-secret/);
  await runtime.execute({ action: "resolve", attempt: "interrupted", tokens: 8, confirm: false });
  assert(runtime.view().runtime.pending);
  await runtime.execute({ action: "resolve", attempt: "interrupted", tokens: 8, confirm: true });
  assert.equal(runtime.view().runtime.pending, undefined);
  assert.equal(runtime.view().runtime.unknownRequests, 0);
  assert.equal(runtime.view().runtime.confirmedTokens, 8);
  assert.equal(runtime.view().runtime.used, 1);
  runtime.close();
});

test("04.4 cancellation and writer changes during approval cannot transfer or change provider", async (t) => {
  let approve: ((yes: boolean) => void) | undefined;
  const runtime = openInference(profile(t), {
    env,
    approve: async () =>
      new Promise<boolean>((resolve) => {
        approve = resolve;
      }),
    fetch: async () => assert.fail("cancelled request transferred"),
  });
  await runtime.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
  assert(runtime.provider);
  const controller = new AbortController();
  const result = (async () => {
    for await (const _ of runtime.provider?.stream({
      brief: "system",
      text: "user",
      attempt: "cancelled",
      signal: controller.signal,
    }) ?? []) {
    }
  })();
  const changed = await runtime.execute({ action: "select", provider: "manual", model: "" });
  assert.match(changed.error ?? "", /Wait/);
  controller.abort();
  assert(approve);
  approve(true);
  await assert.rejects(result);
  assert.equal(runtime.view().runtime.used, 0);
  assert.equal(runtime.view().active.provider, "groq");
  runtime.close();
});

test("04.4 refreshed model IDs route exactly and model-specific options do not leak to other models", async (t) => {
  const dir = profile(t);
  const runtime = openInference(dir, {
    env,
    approve: async () => true,
    fetch: async (_, init) => {
      if (init?.method === "GET")
        return Response.json({ data: [{ id: "llama-3.3-70b-versatile" }] });
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.model, "llama-3.3-70b-versatile");
      assert.equal(payload.reasoning_effort, undefined);
      assert.equal(payload.include_reasoning, undefined);
      return new Response(complete, { headers: { "content-type": "text/event-stream" } });
    },
  });
  await runtime.execute({ action: "refresh", provider: "groq" });
  await runtime.execute({ action: "select", provider: "groq", model: "llama-3.3-70b-versatile" });
  await send(runtime, "llama");
  assert.equal(
    runtime.view().providers.find((p) => p.id === "groq")?.models[0]?.verification,
    "verified",
  );
  runtime.close();
  const reopened = openInference(dir, {
    env,
    approve: async () => false,
    fetch: async () => assert.fail("startup must be offline"),
  });
  assert.equal(reopened.view().active.model, "llama-3.3-70b-versatile");
  assert.equal(
    reopened
      .view()
      .providers.find((p) => p.id === "groq")
      ?.models.find((m) => m.id === "llama-3.3-70b-versatile")?.verification,
    "verified",
  );
  reopened.close();
});

test("04.4 Ctrl+C at a provider approval prompt forwards to owner shutdown and closes the prompt", async () => {
  const { ownerApproval } = await import("../../src/app/approval.ts");
  let interrupt: (() => void) | undefined;
  let stopped = 0;
  let closed = 0;
  const approve = ownerApproval(
    () => {
      stopped++;
    },
    () => ({
      on(event: string, callback: () => void) {
        if (event === "SIGINT") interrupt = callback;
        return this;
      },
      async question() {
        interrupt?.();
        throw Error("interrupted");
      },
      close() {
        closed++;
      },
    }),
  );
  await assert.rejects(approve("preview", new AbortController().signal), /interrupted/);
  assert.equal(stopped, 1);
  assert.equal(closed, 1);
});

test("04.4 browser approval binds one exact review and clears cancelled, stale and closed decisions", async () => {
  const { browserApproval } = await import("../../src/app/approval.ts");
  const review = browserApproval();
  const first = new AbortController();
  const result = review.approve("Exact provider and content preview", first.signal);
  const pending = review.pending();
  assert(pending);
  assert.match(pending.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(Object.keys(pending).sort(), ["id", "preview"]);
  assert.equal(pending.preview, "Exact provider and content preview");
  assert.equal(review.decide("stale", true), false);
  assert.equal(await review.approve("Overlapping request", new AbortController().signal), false);
  assert.equal(review.decide(pending.id, true), true);
  assert.equal(await result, true);
  assert.equal(review.pending(), undefined);
  assert.equal(review.decide(pending.id, true), false);
  const cancelled = new AbortController();
  const cancelledResult = review.approve("Cancelled preview", cancelled.signal);
  const cancelledId = review.pending()?.id;
  cancelled.abort();
  assert.equal(await cancelledResult, false);
  assert.equal(review.pending(), undefined);
  assert.equal(review.decide(cancelledId ?? "", true), false);
  const closing = review.approve("Closing preview", new AbortController().signal);
  review.close();
  assert.equal(await closing, false);
  assert.equal(review.pending(), undefined);
  assert.equal(await review.approve("After close", new AbortController().signal), false);
});

test("04.4 authenticated browser transfer review permits only its exact request and cancellation revokes review", async (t) => {
  const { browserApproval } = await import("../../src/app/approval.ts");
  const { openApp } = await import("../../src/app/index.ts");
  const { listen } = await import("../../src/app/http.ts");
  const review = browserApproval();
  const dir = profile(t);
  const sent: {
    model: string;
    messages: { role: string; content: string }[];
    max_tokens: number;
  }[] = [];
  const runtime = openInference(dir, {
    env,
    approve: review.approve,
    review,
    initial: { provider: "groq", model: "openai/gpt-oss-20b" },
    fetch: async (_, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(complete, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const app = await openApp(dir, undefined, undefined, runtime);
  const service = await listen(app);
  const bootstrap = await fetch(`${service.origin}/bootstrap`, {
    method: "POST",
    headers: { origin: service.origin, "content-type": "application/json" },
    body: JSON.stringify({ bootstrap: service.bootstrap }),
  });
  const session = await bootstrap.json();
  const headers = {
    origin: service.origin,
    cookie: bootstrap.headers.get("set-cookie")?.split(";")[0] ?? "",
    "x-csrf-token": session.csrf,
    "content-type": "application/json",
  };
  const request = async (path: string, body: unknown) => {
    const response = await fetch(`${service.origin}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const wait = async (predicate: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("The expected committed transfer state did not arrive");
  };
  let ordinal = 0;
  const start = async (text: string) => {
    const room = await request("/api", { op: "open" });
    await request("/api", {
      op: "send",
      scope: room.scope,
      expected: room.cursor,
      id: `browser-review-${++ordinal}`,
      text,
    });
    await wait(async () => !!(await request("/inference", { action: "status" })).runtime.transfer);
    return (await request("/inference", { action: "status" })).runtime.transfer;
  };
  try {
    const pending = await start("Write one quiet ending · نهاية هادئة");
    const status = await request("/inference", { action: "status" });
    assert.equal(status.runtime.approval, "browser");
    assert.equal(sent.length, 0, "Preparing a review never transfers content");
    assert.doesNotMatch(pending.preview, /fixture-secret/);
    const untrusted = await fetch(`${service.origin}/inference`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approveTransfer", id: pending.id, confirm: true }),
    });
    assert.equal(untrusted.status, 403);
    assert.match(
      (await request("/inference", { action: "approveTransfer", id: "stale", confirm: true }))
        .error,
      /stale|review|pending/i,
    );
    assert.match(
      (await request("/inference", { action: "approveTransfer", id: pending.id, confirm: false }))
        .error,
      /confirm|review|invalid/i,
    );
    assert.equal(sent.length, 0);
    const exact = JSON.parse(pending.preview);
    await request("/inference", { action: "approveTransfer", id: pending.id, confirm: true });
    await wait(
      async () =>
        sent.length === 1 && !(await request("/inference", { action: "status" })).runtime.pending,
    );
    assert.equal(sent[0]?.model, exact.model);
    assert.equal(sent[0]?.max_tokens, exact.maxOutput);
    assert.deepEqual(sent[0]?.messages, [
      { role: "system", content: exact.brief },
      { role: "user", content: exact.text },
    ]);
    await wait(async () => !(await request("/inference", { action: "status" })).runtime.transfer);
    const declined = await start("Do not transfer this second request");
    await request("/inference", { action: "declineTransfer", id: declined.id, confirm: true });
    await wait(async () => !(await request("/inference", { action: "status" })).runtime.transfer);
    assert.equal(sent.length, 1, "Declining a review makes zero further provider calls");
    const cancelled = await start("Cancel this third request before approval");
    const room = await request("/api", { op: "open" });
    const feed = await request("/api", { op: "feed", scope: room.scope, after: 0 });
    const task = feed.events.findLast((event: { type: string }) => event.type === "running").task;
    await request("/api", {
      op: "stop",
      scope: room.scope,
      expected: room.cursor,
      id: "stop-browser-review",
      task,
    });
    await wait(async () => !(await request("/inference", { action: "status" })).runtime.transfer);
    await wait(async () => {
      const latest = await request("/api", { op: "open" });
      const history = await request("/api", { op: "feed", scope: latest.scope, after: 0 });
      return history.events.some(
        (event: { type: string; task?: string; tokens?: number }) =>
          event.task === task && event.type === "interrupted" && event.tokens === 0,
      );
    });
    assert.match(
      (await request("/inference", { action: "approveTransfer", id: cancelled.id, confirm: true }))
        .error,
      /stale|review|pending/i,
    );
    assert.equal(sent.length, 1, "Cancelled review IDs cannot transfer a later request");
    assert.equal((await request("/inference", { action: "status" })).runtime.used, 1);
    const finalRoom = await request("/api", { op: "open" });
    const finalHistory = await request("/api", { op: "feed", scope: finalRoom.scope, after: 0 });
    assert.equal(
      finalHistory.events.filter((event: { type: string }) => event.type === "completed").length,
      1,
    );
    assert.equal(
      finalHistory.events.filter(
        (event: { type: string; tokens?: number }) =>
          event.type === "cancelled" && event.tokens === 0,
      ).length,
      1,
    );
    assert.equal(
      finalHistory.events.some((event: { type: string }) => event.type === "uncertain"),
      false,
    );
  } finally {
    review.close();
    await service.close();
    await app.close();
    runtime.close();
  }
});

test("04.4 Cloudflare catalog follows account pages and preserves the selection on authentication failure", async (t) => {
  let calls = 0;
  let reject = false;
  const runtime = openInference(profile(t), {
    env: { ...env, CLOUDFLARE_API_TOKEN: "fixture-secret", CLOUDFLARE_ACCOUNT_ID: "a".repeat(32) },
    approve: async () => true,
    fetch: async (url) => {
      calls++;
      if (reject) return new Response("fixture-secret", { status: 403 });
      assert.match(String(url), /\/ai\/models\/search\?task=Text%20Generation/);
      if (calls === 2) assert.match(String(url), /page=2$/);
      return Response.json({
        success: true,
        result: [
          {
            name:
              calls === 1
                ? "@cf/meta/llama-3.1-8b-instruct-fp8-fast"
                : "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          },
        ],
        result_info: { total_pages: 2 },
      });
    },
  });
  const refreshed = await runtime.execute({ action: "refresh", provider: "cloudflare" });
  assert.equal(refreshed.providers.find((p) => p.id === "cloudflare")?.models.length, 2);
  assert.equal(calls, 2);
  await runtime.execute({
    action: "select",
    provider: "cloudflare",
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  });
  reject = true;
  const failed = await runtime.execute({ action: "refresh", provider: "cloudflare" });
  assert.match(failed.error ?? "", /permissions/);
  assert.equal(failed.active.model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  assert.doesNotMatch(JSON.stringify(failed), /fixture-secret/);
  runtime.close();
});

test("04.4 app changes the actual runtime writer and rejects selection while a reply is awaiting approval", async (t) => {
  const { openApp } = await import("../../src/app/index.ts");
  const dir = profile(t);
  let approve: ((value: boolean) => void) | undefined;
  let started: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const runtime = openInference(dir, {
    env,
    approve: async () => {
      started?.();
      return new Promise<boolean>((resolve) => {
        approve = resolve;
      });
    },
    fetch: async () => new Response(complete, { headers: { "content-type": "text/event-stream" } }),
  });
  const app = await openApp(dir, undefined, undefined, runtime);
  try {
    assert(app.inference);
    assert.deepEqual(await app.execute({ op: "capabilities" }), {
      kind: "capabilities",
      writer: false,
    });
    await app.inference({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
    const caps = await app.execute({ op: "capabilities" });
    assert(caps.kind === "capabilities" && caps.writer && caps.trial === "openai/gpt-oss-20b");
    const room = await app.execute({ op: "open" });
    assert(room.kind === "room");
    const sending = app.execute({
      op: "send",
      scope: room.scope,
      expected: 0,
      id: "writer-change",
      text: "Write the ending.",
    });
    const concurrent = await app.inference({ action: "select", provider: "manual", model: "" });
    assert.match(concurrent.error ?? "", /Wait/);
    await sending;
    await waiting;
    assert.match(
      (await app.inference({ action: "select", provider: "manual", model: "" })).error ?? "",
      /Wait/,
    );
    assert(approve);
    approve(true);
    let settled = false;
    for (let i = 0; i < 100; i++) {
      const history = await app.execute({ op: "feed", scope: room.scope, after: 0 });
      if (history.kind === "feed" && history.events.some((e) => e.type === "completed")) {
        settled = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert(settled);
    let selection = await app.inference({ action: "select", provider: "manual", model: "" });
    for (let i = 0; selection.error && /Wait/.test(selection.error) && i < 100; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      selection = await app.inference({ action: "select", provider: "manual", model: "" });
    }
    assert.equal(
      selection.error,
      undefined,
      "selection succeeds after scheduler releases its slot",
    );
    const manual = await app.execute({ op: "capabilities" });
    assert(manual.kind === "capabilities" && !manual.writer && !manual.trial);
  } finally {
    await app.close();
    runtime.close();
  }
});

test("04.4 automatic runtime dispatches without approval while enforcing its durable allowance", async (t) => {
  const dir = profile(t);
  let calls = 0;
  const runtime = openInference(dir, {
    env: { ...env, TOLKITO_REQUEST_LIMIT: "1" },
    initial: { provider: "groq", model: "openai/gpt-oss-20b" },
    fetch: async () => {
      calls++;
      return new Response(
        "data: " +
          JSON.stringify({
            choices: [{ delta: { content: "An automatic reply." }, finish_reason: null }],
          }) +
          "\n\ndata: " +
          JSON.stringify({
            choices: [{ delta: {}, finish_reason: "stop" }],
            usage: { total_tokens: 10 },
          }) +
          "\n\ndata: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  t.after(() => runtime.close());
  assert.equal(runtime.view().runtime.approval, "automatic");
  assert.equal(calls, 0);
  const output = [];
  const provider = runtime.provider;
  assert(provider);
  for await (const part of provider.stream({
    brief: "Synthetic fixture",
    text: "Write one line",
    attempt: "automatic-one",
    signal: new AbortController().signal,
  }))
    output.push(part);
  assert.equal(calls, 1);
  assert(output.some((part) => part.type === "delta"));
  assert.equal(runtime.view().runtime.transfer, undefined);
  await assert.rejects(async () => {
    for await (const _ of provider.stream({
      brief: "Synthetic fixture",
      text: "Another",
      attempt: "automatic-two",
      signal: new AbortController().signal,
    })) {
      /*no second dispatch*/
    }
  }, /allowance/);
  assert.equal(calls, 1);
});

test("hosted output limits retain confirmed usage and mark partial responses", async (t) => {
  const runtime = openInference(profile(t), {
    env: { ...env, TOLKITO_REQUEST_LIMIT: "2" },
    fetch: async () =>
      new Response(complete.replace('"stop"', '"length"'), {
        headers: { "content-type": "text/event-stream" },
      }),
  });
  t.after(() => runtime.close());
  await runtime.execute({ action: "select", provider: "groq", model: "openai/gpt-oss-20b" });
  assert.deepEqual((await send(runtime, "limited")).at(-1), {
    type: "done",
    tokens: 12,
    truncated: true,
  });
});

test("04.4 capped tool arguments preserve confirmed usage without delivering a peer action", async (t) => {
  const runtime = openInference(profile(t), {
    env,
    initial: { provider: "groq", model: "openai/gpt-oss-20b" },
    fetch: async () =>
      new Response(
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_cap","type":"function","function":{"name":"consult_peer","arguments":"{"}}]},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: {"choices":[],"usage":{"total_tokens":600}}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ),
  });
  try {
    assert.ok(runtime.provider);
    const parts = [];
    for await (const part of runtime.provider.stream({
      brief: "system",
      text: "draft",
      attempt: "capped-peer",
      signal: new AbortController().signal,
      peerTool: { roles: ["Critic"], required: true },
    }))
      parts.push(part);
    assert.deepEqual(parts, [{ type: "done", tokens: 600, truncated: true }]);
    assert.equal(runtime.view().runtime.unknownRequests, 0);
  } finally {
    runtime.close();
  }
});
