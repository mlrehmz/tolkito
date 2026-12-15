import { replacesWork } from "../direction/index.ts";
import { scheduler } from "../execution/index.ts";
import type { Provider } from "../inference/index.ts";
import type { InferenceRuntime, InferenceView } from "../inference/runtime.ts";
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
  inference?(request: unknown): Promise<InferenceView>;
  close(): Promise<void>;
}
export async function openApp(
  dir: string,
  observe?: (entry: Diagnostic) => void,
  initialProvider?: Provider,
  runtime?: InferenceRuntime | ((readOnly: boolean) => InferenceRuntime),
): Promise<App> {
  const store = await openStore(dir);
  let inference: InferenceRuntime | undefined;
  try {
    inference = typeof runtime === "function" ? runtime(store.readOnly) : runtime;
  } catch (error) {
    await store.close();
    throw error;
  }
  let admissions = 0;
  let selecting = false;
  let provider = inference?.provider ?? initialProvider;
  let runner = provider && !store.readOnly ? scheduler(store, provider) : undefined;
  return {
    ...(inference
      ? {
          async inference(input: unknown) {
            const mutating =
              input !== null &&
              typeof input === "object" &&
              "action" in input &&
              input.action !== "status";
            const transferDecision =
              input !== null &&
              typeof input === "object" &&
              "action" in input &&
              ["approveTransfer", "declineTransfer"].includes(String(input.action));
            if (
              mutating &&
              (store.readOnly || ((admissions > 0 || runner?.isBusy()) && !transferDecision))
            )
              return {
                ...inference.view(),
                error: store.readOnly
                  ? "Recovery image · writer settings are read-only."
                  : "Wait for the current reply before changing writer settings.",
              };
            const selection = mutating && input.action === "select";
            if (selection && selecting)
              return { ...inference.view(), error: "Selection in progress." };
            if (selection) selecting = true;
            try {
              const result = await inference.execute(input);
              if (provider !== inference.provider) {
                runner?.close();
                provider = inference.provider;
                runner = provider && !store.readOnly ? scheduler(store, provider) : undefined;
              }
              return result;
            } finally {
              if (selection) selecting = false;
            }
          },
        }
      : {}),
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
      if (request?.op === "direct" && request.action.kind === "team" && !provider?.peerTools)
        return { kind: "error", code: "unavailable" };
      const startsWork =
        request &&
        (["send", "direct", "resume", "confirm", "resumeRoom", "memory"].includes(request.op) ||
          (request.op === "evolve" && request.action.kind === "run"));
      if (startsWork && selecting) return { kind: "error", code: "conflict" };
      if (startsWork) admissions++;
      try {
        let result: Result = request
          ? await store.execute(request)
          : { kind: "error", code: "invalid" };
        if (result.kind === "capabilities") {
          result = {
            ...result,
            writer: !!runner,
            ...(runner && provider?.peerTools ? { peerTools: true as const } : {}),
            ...(provider?.supervised ? { trial: provider.model } : {}),
            ...(store.readOnly ? { readOnly: true as const } : {}),
          };
        }
        if (request && result.kind === "receipt") {
          for (const task of result.stoppedTasks ?? []) runner?.stop(task, result.cursor);
          for (const study of result.stoppedStudies ?? []) runner?.dispose(study);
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
      } finally {
        if (startsWork) admissions--;
      }
    },
    close: async () => {
      runner?.close();
      try {
        await store.close();
      } finally {
        if (typeof runtime === "function") inference?.close();
      }
    },
  };
}
