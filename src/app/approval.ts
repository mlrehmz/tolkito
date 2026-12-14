import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import type { Approval } from "../inference/session.ts";

/** One volatile, exact transfer review. A decision never authorizes later requests. */
export function browserApproval() {
  let closed = false;
  let current: { id: string; preview: string; settle(allow: boolean): void } | undefined;
  const approve: Approval = (preview, signal) => {
    if (closed || current || signal.aborted) return Promise.resolve(false);
    const id = randomUUID();
    return new Promise<boolean>((resolve) => {
      const cancel = () => settle(false);
      function settle(allow: boolean) {
        if (current?.id !== id) return;
        current = undefined;
        signal.removeEventListener("abort", cancel);
        resolve(allow);
      }
      current = { id, preview, settle };
      signal.addEventListener("abort", cancel, { once: true });
    });
  };
  return {
    approve,
    pending() {
      return current ? { id: current.id, preview: current.preview } : undefined;
    },
    decide(id: string, allow: boolean) {
      if (!current || current.id !== id) return false;
      current.settle(allow);
      return true;
    },
    close() {
      closed = true;
      current?.settle(false);
    },
  };
}

type Prompt = {
  on(event: "SIGINT", listener: () => void): unknown;
  question(query: string, options: { signal: AbortSignal }): Promise<string>;
  close(): void;
};
/** readline owns Ctrl+C while a prompt is open; forward it to normal app shutdown. */
export function ownerApproval(
  shutdown: () => void,
  open: () => Prompt = () => createInterface({ input: process.stdin, output: process.stdout }),
): Approval {
  return async (preview, signal) => {
    const tty = open();
    tty.on("SIGINT", shutdown);
    try {
      return (
        (await tty.question(
          `\nSend this request to the selected provider?\n${preview}\nType SEND to approve this request only. Any other answer declines.\n`,
          { signal },
        )) === "SEND"
      );
    } finally {
      tty.close();
    }
  };
}
