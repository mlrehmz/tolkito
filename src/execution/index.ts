import type { Provider } from "../inference/index.ts";
import type { Store } from "../store/index.ts";
import type { Outcome } from "../store/turns.ts";

export function scheduler(store: Store, provider: Provider) {
  let busy = false,
    closed = false,
    pending = false;
  let active: { cursor: number; task: string; controller: AbortController } | undefined;
  async function run(claim: Extract<Outcome, { kind: "claim" }>) {
    const { task, attempt, brief, text } = claim;
    const controller = new AbortController();
    active = { task, controller, cursor: claim.cursor };
    let buffer = "",
      sequence = 0,
      received = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    function expired() {
      if (claim.expires === undefined || Date.now() < claim.expires) return false;
      controller.abort();
      buffer = "";
      return true;
    }
    let writes = Promise.resolve(true);
    function flush() {
      clearTimeout(timer);
      timer = undefined;
      if (!expired() && buffer) {
        const batch = { op: "publish" as const, attempt, sequence: ++sequence, text: buffer };
        buffer = "";
        writes = writes.then(
          async (ok) => ok && (expired() || (await store.internal(batch)).kind === "receipt"),
        );
      }
      return writes;
    }
    let tokens: number | undefined;
    try {
      if (expired()) {
        throw new Error("Specialist deadline reached before dispatch");
      }
      if (claim.expires !== undefined) {
        // Abort requests a stop; the provider iterator still owns the occupied slot.
        deadlineTimer = setTimeout(() => controller.abort(), claim.expires - Date.now());
      }
      for await (const part of provider.stream({
        brief,
        text,
        attempt,
        signal: controller.signal,
      })) {
        if (closed) break;
        expired();
        if (part.type === "done") {
          tokens = part.tokens;
          break;
        }
        if (controller.signal.aborted || part.sequence <= received) continue;
        // Apply backpressure before collecting another batch from the adapter.
        if (!(await writes)) break;
        if (expired() || controller.signal.aborted) continue;
        if (
          part.sequence !== ++received ||
          part.text.includes("\0") ||
          Buffer.byteLength(part.text) > 32768
        )
          break;
        if (Buffer.byteLength(buffer + part.text) > 32768 && !(await flush())) break;
        buffer += part.text;
        timer ??= setTimeout(() => void flush(), 50);
      }
    } catch {
      tokens = undefined;
    } finally {
      clearTimeout(deadlineTimer);
    }
    const saved = await flush();
    if (!closed)
      await store.internal({
        op: "finish",
        attempt,
        ...(tokens === undefined || (!saved && !controller.signal.aborted) ? {} : { tokens }),
      });
    active = undefined;
  }
  async function pump() {
    if (busy || closed) return;
    busy = true;
    try {
      while (!closed) {
        pending = false;
        const claim = await store.internal({
          op: "claim",
          model: provider.model,
          ...(provider.local === true ? { local: true } : {}),
        });
        if (closed) break;
        if (claim.kind === "claim") await run(claim);
        else if (!pending) break;
      }
    } finally {
      busy = false;
    }
  }
  return {
    wake() {
      pending = true;
      void pump();
    },
    invalidateMemory(cursor: number) {
      if (active && cursor > active.cursor) active.controller.abort();
    },
    invalidateStudio(cursor: number) {
      if (active?.task.startsWith("studio-") && cursor > active.cursor) active.controller.abort();
    },
    stop(task: string, cursor: number) {
      if (active?.task === task && cursor > active.cursor) active.controller.abort();
    },
    close() {
      closed = true;
      active?.controller.abort();
    },
  };
}
