import type { Role } from "../agents/index.ts";
import { visibleContent } from "./visible.ts";
export type PeerAction = { role: Role; question: string };
/** The adapter proves this attempt never entered its external transport. */
export class NotDispatchedError extends Error {
  override name = "NotDispatchedError";
}
/** A provider never owns scheduling or releases an execution slot. */
export type Provider = {
  local?: boolean;
  supervised?: true;
  peerTools?: true;
  model: string;
  stream(input: {
    brief: string;
    text: string;
    attempt: string;
    signal: AbortSignal;
    maxOutput?: 1024;
    peerTool?: { roles: Role[]; required?: true };
  }): AsyncIterable<
    | { type: "delta"; text: string; sequence: number }
    | { type: "done"; tokens: number; truncated?: boolean; peerAction?: PeerAction }
  >;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Construct a loopback-only llama.cpp chat provider; no connection is made here. */
export function localProvider(endpoint: string, model: string): Provider {
  const url = new URL(endpoint);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid local endpoint");
  if (typeof model !== "string" || model.trim().length === 0 || Buffer.byteLength(model) > 256)
    throw new Error("Invalid model");
  if (url.pathname === "/") url.pathname = "/v1/chat/completions";
  return {
    local: true,
    model,
    async *stream(input) {
      if (
        typeof input.brief !== "string" ||
        typeof input.text !== "string" ||
        Buffer.byteLength(input.brief) + Buffer.byteLength(input.text) > 32768 ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(input.attempt)
      )
        throw new Error("Invalid generation input");
      try {
        input.signal.throwIfAborted();
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model,
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: 512,
            messages: [
              { role: "system", content: input.brief },
              { role: "user", content: input.text },
            ],
          }),
          signal: input.signal,
          redirect: "error",
        });
        if (
          !response.ok ||
          !response.body ||
          response.headers.get("content-type")?.split(";")[0]?.trim() !== "text/event-stream"
        ) {
          await response.body?.cancel().catch(() => {});
          throw new Error("Provider outcome unknown");
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let pending = "";
        const visible = visibleContent();
        let sequence = 0;
        let receivedBytes = 0;
        let tokens: number | undefined;
        let finished: string | undefined;
        try {
          for (;;) {
            input.signal.throwIfAborted();
            const chunk = await reader.read();
            if (chunk.done) break;
            receivedBytes += chunk.value.byteLength;
            if (receivedBytes > 4194304) throw new Error("Provider outcome unknown");
            pending += decoder.decode(chunk.value, { stream: true });
            for (;;) {
              input.signal.throwIfAborted();
              const boundary = /\r?\n\r?\n/.exec(pending);
              if (!boundary) {
                if (Buffer.byteLength(pending) > 65536) throw new Error("Provider outcome unknown");
                break;
              }
              if (Buffer.byteLength(pending.slice(0, boundary.index)) > 65536)
                throw new Error("Provider outcome unknown");
              const event = pending.slice(0, boundary.index);
              pending = pending.slice(boundary.index + boundary[0].length);
              const data = event
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trimStart())
                .join("\n");
              if (!data) continue;
              if (data === "[DONE]") {
                if (tokens === undefined || !finished) throw new Error("Provider outcome unknown");
                const suffix = visible.finish();
                if (suffix) yield { type: "delta", text: suffix, sequence: ++sequence };
                yield {
                  type: "done",
                  tokens,
                  ...(finished === "length" ? { truncated: true } : {}),
                };
                return;
              }
              const value: unknown = JSON.parse(data);
              if (!record(value) || !Array.isArray(value.choices))
                throw new Error("Provider outcome unknown");
              if (value.choices.length > 1) throw new Error("Provider outcome unknown");
              for (const choice of value.choices) {
                input.signal.throwIfAborted();
                if (!record(choice) || !record(choice.delta))
                  throw new Error("Provider outcome unknown");
                if (
                  finished ||
                  Object.keys(choice.delta).some((key) => key !== "content" && key !== "role")
                )
                  throw new Error("Provider outcome unknown");
                if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
                  if (
                    typeof choice.finish_reason !== "string" ||
                    !["stop", "length"].includes(choice.finish_reason)
                  )
                    throw new Error("Provider outcome unknown");
                  finished = choice.finish_reason;
                }
                if (
                  choice.delta.content !== undefined &&
                  choice.delta.content !== null &&
                  typeof choice.delta.content !== "string"
                )
                  throw new Error("Provider outcome unknown");
                if (typeof choice.delta.content === "string" && choice.delta.content.length > 0) {
                  const text = visible.push(choice.delta.content);
                  if (text) yield { type: "delta", text, sequence: ++sequence };
                }
              }
              if (value.usage !== undefined && value.usage !== null) {
                if (
                  !record(value.usage) ||
                  !Number.isSafeInteger(value.usage.total_tokens) ||
                  (value.usage.total_tokens as number) < 0 ||
                  (tokens !== undefined && tokens !== value.usage.total_tokens)
                )
                  throw new Error("Provider outcome unknown");
                tokens = value.usage.total_tokens as number;
              }
            }
          }
          throw new Error("Provider outcome unknown");
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      } catch {
        throw new Error("Provider outcome unknown");
      }
    },
  };
}
