import { replacesWork } from "../direction/index.ts";
import { scheduler } from "../execution/index.ts";
import type { Provider } from "../inference/index.ts";
import { openStore } from "../store/index.ts";
import type { Request, Result } from "../studio/contracts.ts";
import { parseRequest } from "../studio/validation.ts";

export type Diagnostic = {
  operation: Request["op"] | "capabilities" | "unknown";
  outcome: Exclude<Result["kind"], "error"> | Extract<Result, { kind: "error" }>["code"];
};
/** Trusted local owner entry point. HTTP callers must pass through listen(). */
export interface App {
  execute(request: unknown): Promise<Result>;
  close(): Promise<void>;
}
export async function openApp(
  dir: string,
  observe?: (entry: Diagnostic) => void,
  provider?: Provider,
): Promise<App> {
  const store = await openStore(dir);
  const runner = provider && !store.readOnly ? scheduler(store, provider) : undefined;
  return {
    async execute(input) {
      const request = parseRequest(input);
      if (
        provider?.supervised &&
        request?.op === "memory" &&
        request.action.kind === "save" &&
        request.action.source === "reference"
      )
        return { kind: "error", code: "denied" };
      if (
        request?.op === "evolve" &&
        request.action.kind === "run" &&
        (!runner || provider?.local !== true)
      )
        return { kind: "error", code: "denied" };
      let result: Result = request
        ? await store.execute(request)
        : { kind: "error", code: "invalid" };
      if (result.kind === "capabilities") {
        result = {
          ...result,
          writer: !!runner,
          ...(provider?.supervised ? { trial: provider.model } : {}),
          ...(store.readOnly ? { readOnly: true as const } : {}),
        };
      }
      if (request && result.kind === "receipt") {
        if (request.op === "evolve") {
          if (request.action.kind === "run") runner?.wake();
          if (request.action.kind === "dispose") runner?.dispose(request.action.id);
        }
        if (
          request.op === "evaluate" &&
          "role" in request.action &&
          request.action.kind !== "recommend"
        ) {
          const changed = request.action;
          runner?.invalidateBehavior(
            changed.role,
            result.cursor,
            "expected" in changed ? undefined : changed.version,
          );
        }
        if (request.op === "memory") {
          runner?.invalidateMemory(result.cursor);
          runner?.wake();
        }
        if (request.op === "direct" && replacesWork(request.action))
          runner?.invalidateStudio(result.cursor);
        if (
          request.op === "resumeRoom" ||
          request.op === "send" ||
          request.op === "direct" ||
          request.op === "resume" ||
          request.op === "confirm"
        )
          runner?.wake();
        if ("task" in request && request.op !== "resume" && request.op !== "confirm")
          runner?.stop(request.task, result.cursor);
      }
      try {
        observe?.({
          operation: request?.op ?? "unknown",
          outcome: result.kind === "error" ? result.code : result.kind,
        });
      } catch {
        // A local diagnostic sink cannot change the outcome of a committed operation.
      }
      return result;
    },
    close: () => {
      runner?.close();
      return store.close();
    },
  };
}
