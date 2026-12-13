import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineTask, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { OpenEngine } from "../engine.ts";

/** Native Pi tasks execute only a callback authorized in this process. */
export const open: OpenEngine = async (path, provider) => {
  const context = BACKGROUND_CONTEXT;
  // Permits are deliberately not persisted: a reopened scheduler may abort old
  // tasks, but it cannot acquire authority to call an external boundary again.
  const permits = new Set<string>();
  const Dispatch = defineTask<
    { task: string; attempt: number; permit: string },
    { phase: "dispatch" },
    null
  >({
    name: "tolkito.scripted-dispatch",
    version: 1,
    initial: () => ({ phase: "dispatch" }),
    phases: {
      dispatch: async (task, runtime, ctx) => {
        if (!permits.delete(task.input.permit))
          throw Error("Pi dispatch lacks current authorization");
        await provider(task.input.task, task.input.attempt);
        await runtime.commit(
          () => ({ status: "terminal", outcome: { status: "completed", result: null } }),
          ctx,
        );
      },
    },
    abort: async (_task, runtime, ctx) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
  });
  const registry = createRegistry();
  registry.install({ name: "tolkito-scripted", tasks: [Dispatch] });
  const storage = await openNodeSqliteStorage(`${path}.pi`);
  const harness = await Harness.open(
    storage,
    {
      registry,
      // No model registry or provider is configured, even if credentials exist.
      models: () => {
        throw Error("Model execution is disabled in the durability lab");
      },
    },
    context,
  );
  let closed = false;
  try {
    const root = await harness.root(context);
    return {
      dispatch: async (task, attempt) => {
        if (closed) throw Error("Pi engine is closed");
        const permit = randomUUID();
        permits.add(permit);
        try {
          const id = await root.commit(
            (tx) =>
              tx.createTask(
                Dispatch,
                { task, attempt, permit },
                {
                  ownership: { kind: "conversation" },
                  abandonOnRestart: true,
                },
              ),
            context,
          );
          // Waiting enables native scheduling only after durable admission. On a
          // restart the native scheduler aborts all inherited tasks before running.
          const receipt = await harness.waitForTask(id, context);
          if (receipt.state.outcome.status !== "completed") {
            throw Error(`Pi dispatch ended as ${receipt.state.outcome.status}`);
          }
        } finally {
          permits.delete(permit);
        }
      },
      close: async () => {
        closed = true;
        permits.clear();
        await harness.close(context);
      },
    };
  } catch (error) {
    await harness.close(context);
    throw error;
  }
};
