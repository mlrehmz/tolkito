import assert from "node:assert/strict";
import test from "node:test";
import { scheduler } from "../../src/execution/index.ts";
import type { Provider } from "../../src/inference/index.ts";
import type { Store } from "../../src/store/index.ts";
import type { Internal, Outcome } from "../../src/store/turns.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function profile(expires: number) {
  const commands: Internal[] = [];
  const finished = deferred<Extract<Internal, { op: "finish" }>>();
  let claimed = false;
  const store: Store = {
    readOnly: false,
    async execute() {
      return { kind: "error", code: "unavailable" };
    },
    async close() {},
    async internal(command) {
      commands.push(command);
      if (command.op === "claim") {
        if (claimed) return { kind: "idle" };
        claimed = true;
        return {
          kind: "claim",
          cursor: 1,
          task: "studio-specialist",
          attempt: "specialist-attempt",
          brief: "Synthetic specialist",
          text: "Check continuity",
          expires,
        } satisfies Outcome;
      }
      if (command.op === "finish") finished.resolve(command);
      return { kind: "receipt", event: "event", cursor: commands.length };
    },
  };
  return { store, commands, finished: finished.promise };
}

test("06.4 an expired specialist never reaches the provider", { timeout: 2000 }, async (t) => {
  const state = profile(Date.now() - 1);
  let starts = 0;
  const provider: Provider = {
    model: "scripted",
    async *stream() {
      starts++;
      yield { type: "done", tokens: 3 };
    },
  };
  const execution = scheduler(state.store, provider);
  t.after(() => execution.close());
  execution.wake();
  const finish = await state.finished;
  assert.deepEqual(
    { starts, finish },
    { starts: 0, finish: { op: "finish", attempt: "specialist-attempt" } },
  );
});

test("06.4 expiry aborts streaming and holds the slot while late output is suppressed", {
  timeout: 2000,
}, async (t) => {
  const state = profile(Date.now() + 60);
  const ignored = deferred<void>();
  const release = deferred<void>();
  let aborted = false;
  const provider: Provider = {
    model: "scripted",
    async *stream({ signal }) {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      aborted = signal.aborted;
      yield { type: "delta", text: "Too late", sequence: 1 };
      ignored.resolve();
      await release.promise;
      yield { type: "done", tokens: 3 };
    },
  };
  const execution = scheduler(state.store, provider);
  t.after(() => {
    release.resolve();
    execution.close();
  });
  execution.wake();
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const observed = await Promise.race([
    ignored.promise.then(() => true),
    new Promise<boolean>((resolve) => {
      watchdog = setTimeout(() => resolve(false), 500);
    }),
  ]);
  clearTimeout(watchdog);
  execution.wake();
  assert.deepEqual(
    { observed, aborted, commands: state.commands },
    { observed: true, aborted: true, commands: [{ op: "claim", model: "scripted" }] },
  );
  release.resolve();
  await state.finished;
});

test("06.4 wall-clock expiry suppresses output even before the deadline timer runs", {
  timeout: 2000,
}, async (t) => {
  let now = Date.now();
  const expires = now + 10000;
  t.mock.method(Date, "now", () => now);
  const state = profile(expires);
  const provider: Provider = {
    model: "scripted",
    async *stream() {
      now = expires;
      yield { type: "delta", text: "Expired output", sequence: 1 };
      yield { type: "done", tokens: 3 };
    },
  };
  const execution = scheduler(state.store, provider);
  t.after(() => execution.close());
  execution.wake();
  const finish = await state.finished;
  assert.deepEqual(
    { publications: state.commands.filter((command) => command.op === "publish"), finish },
    { publications: [], finish: { op: "finish", attempt: "specialist-attempt", tokens: 3 } },
  );
});

test("06.4 a provider ending after abort without done leaves the outcome uncertain", {
  timeout: 2000,
}, async (t) => {
  const state = profile(Date.now() + 60);
  const provider: Provider = {
    model: "scripted",
    async *stream({ signal }) {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      yield { type: "delta", text: "Late output without termination proof", sequence: 1 };
    },
  };
  const execution = scheduler(state.store, provider);
  t.after(() => execution.close());
  execution.wake();
  const finish = await state.finished;
  assert.deepEqual(
    { publications: state.commands.filter((command) => command.op === "publish"), finish },
    { publications: [], finish: { op: "finish", attempt: "specialist-attempt" } },
  );
});

test("06.4 unpublished buffered text cannot flush beyond the specialist deadline", {
  timeout: 2000,
}, async (t) => {
  let now = Date.now();
  const expires = now + 10000;
  t.mock.method(Date, "now", () => now);
  const state = profile(expires);
  const provider: Provider = {
    model: "scripted",
    async *stream() {
      yield { type: "delta", text: "Before expiry but still buffered", sequence: 1 };
      now = expires;
      yield { type: "done", tokens: 3 };
    },
  };
  const execution = scheduler(state.store, provider);
  t.after(() => execution.close());
  execution.wake();
  await state.finished;
  assert.deepEqual(
    state.commands.filter((command) => command.op === "publish"),
    [],
  );
});
