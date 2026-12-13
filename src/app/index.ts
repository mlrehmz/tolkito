import { openStore } from "../store/index.ts";
import type { Request, Result } from "../studio/contracts.ts";
import { parseRequest } from "../studio/validation.ts";

export type Diagnostic = {
  operation: Request["op"] | "unknown";
  outcome: Exclude<Result["kind"], "error"> | Extract<Result, { kind: "error" }>["code"];
};
/** Trusted local owner entry point. HTTP callers must pass through listen(). */
export interface App {
  execute(request: unknown): Promise<Result>;
  close(): Promise<void>;
}
export async function openApp(dir: string, observe?: (entry: Diagnostic) => void): Promise<App> {
  const store = await openStore(dir);
  return {
    async execute(input) {
      const request = parseRequest(input);
      const result: Result = request
        ? await store.execute(request)
        : { kind: "error", code: "invalid" };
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
    close: () => store.close(),
  };
}
