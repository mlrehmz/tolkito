import { isRole, type Role } from "../agents/index.ts";
import type { PeerAction, Provider } from "./index.ts";
import { visibleContent } from "./visible.ts";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Transport only: callers must gate every dispatch and reserve quota durably. */
class Rejected extends Error {}
export function cloudTransport(
  vendor: "groq" | "cloudflare",
  env: NodeJS.ProcessEnv,
  selectedModel?: string,
  request: typeof fetch = fetch,
): Provider {
  if (vendor !== "groq" && vendor !== "cloudflare") throw new Error("Invalid provider");
  const key = vendor === "groq" ? env.GROQ_API_KEY : env.CLOUDFLARE_API_TOKEN;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  if (
    !key ||
    ![...key].every((char) => char.charCodeAt(0) >= 33 && char.charCodeAt(0) <= 126) ||
    (vendor === "cloudflare" && !/^[a-fA-F0-9]{32}$/.test(account ?? ""))
  )
    throw new Error("Invalid provider configuration");
  const url =
    vendor === "groq"
      ? "https://api.groq.com/openai/v1/chat/completions"
      : `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`;
  const model =
    selectedModel ??
    (vendor === "groq" ? "openai/gpt-oss-20b" : "@cf/meta/llama-3.1-8b-instruct-fp8-fast");
  if (!/^[A-Za-z0-9@][A-Za-z0-9@/_.:-]{0,255}$/.test(model)) throw new Error("Invalid model");
  const peerTools = vendor === "groq" && model.startsWith("openai/gpt-oss-");
  return {
    model,
    ...(peerTools ? { peerTools: true as const } : {}),
    async *stream(input) {
      if (
        typeof input.brief !== "string" ||
        typeof input.text !== "string" ||
        Buffer.byteLength(input.brief) + Buffer.byteLength(input.text) > 32768 ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(input.attempt)
      )
        throw new Error("Invalid generation input");
      const maxOutput = input.maxOutput ?? 512;
      if ((maxOutput !== 512 && maxOutput !== 1024) || (maxOutput === 1024 && !peerTools))
        throw new Error("Invalid generation input");
      let peerRoles: Role[] | undefined;
      if (input.peerTool !== undefined) {
        if (
          !peerTools ||
          !Array.isArray(input.peerTool.roles) ||
          input.peerTool.roles.length < 1 ||
          input.peerTool.roles.length > 5 ||
          input.peerTool.roles.some((role) => !isRole(role)) ||
          new Set(input.peerTool.roles).size !== input.peerTool.roles.length ||
          (input.peerTool.required !== undefined && input.peerTool.required !== true)
        )
          throw new Error("Invalid generation input");
        peerRoles = [...input.peerTool.roles];
      }
      try {
        input.signal.throwIfAborted();
        const response = await request(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            ...(vendor === "groq" && model.startsWith("openai/gpt-oss-")
              ? { include_reasoning: false, reasoning_effort: "low" }
              : {}),
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: maxOutput,
            ...(peerRoles
              ? {
                  tools: [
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
                            role: { type: "string", enum: peerRoles },
                            question: { type: "string", minLength: 1, maxLength: 512 },
                          },
                        },
                      },
                    },
                  ],
                  ...(input.peerTool?.required ? { tool_choice: "required" } : {}),
                }
              : {}),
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
          if (response.status === 429)
            throw new Rejected("Check provider quota before another trial");
          if ([401, 403].includes(response.status))
            throw new Rejected("Verify credentials and account access");
          if ([400, 404, 422].includes(response.status))
            throw new Rejected("Check model and streaming support");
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
        let toolName = "";
        let toolArguments = "";
        let toolId = "";
        let toolAction: PeerAction | undefined;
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
                if (
                  tokens === undefined ||
                  !finished ||
                  (input.peerTool?.required && finished === "stop") ||
                  (finished === "stop" && (toolId || toolName || toolArguments)) ||
                  (!peerRoles && finished === "tool_calls")
                )
                  throw new Error("Provider outcome unknown");
                if (
                  finished === "tool_calls" &&
                  (!toolAction || toolName !== "consult_peer" || !toolId)
                )
                  throw new Error("Provider outcome unknown");
                const suffix = visible.finish();
                if (suffix) yield { type: "delta", text: suffix, sequence: ++sequence };
                yield {
                  type: "done",
                  tokens,
                  ...(toolAction ? { peerAction: toolAction } : {}),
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
                  (finished &&
                    !(
                      vendor === "cloudflare" &&
                      choice.finish_reason === finished &&
                      Object.keys(choice.delta).length === 0
                    )) ||
                  Object.keys(choice.delta).some(
                    (key) =>
                      key !== "content" &&
                      key !== "role" &&
                      key !== "reasoning" &&
                      key !== "tool_calls",
                  )
                )
                  throw new Error("Provider outcome unknown");
                if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
                  if (
                    typeof choice.finish_reason !== "string" ||
                    !["stop", "length", ...(peerRoles ? ["tool_calls"] : [])].includes(
                      choice.finish_reason,
                    )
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
                if (choice.delta.tool_calls !== undefined) {
                  if (
                    !peerRoles ||
                    !Array.isArray(choice.delta.tool_calls) ||
                    choice.delta.tool_calls.length > 1
                  )
                    throw new Error("Provider outcome unknown");
                  for (const call of choice.delta.tool_calls) {
                    if (
                      !record(call) ||
                      call.index !== 0 ||
                      Object.keys(call).some(
                        (key) => !["index", "id", "type", "function"].includes(key),
                      )
                    )
                      throw new Error("Provider outcome unknown");
                    if (call.id !== undefined) {
                      if (
                        typeof call.id !== "string" ||
                        (toolId && !toolId.startsWith(call.id) && !call.id.startsWith(toolId))
                      )
                        throw new Error("Provider outcome unknown");
                      toolId = call.id;
                    }
                    if (call.type !== undefined && call.type !== "function")
                      throw new Error("Provider outcome unknown");
                    if (call.function !== undefined) {
                      if (
                        !record(call.function) ||
                        Object.keys(call.function).some(
                          (key) => key !== "name" && key !== "arguments",
                        )
                      )
                        throw new Error("Provider outcome unknown");
                      if (call.function.name !== undefined) {
                        if (
                          typeof call.function.name !== "string" ||
                          !"consult_peer".startsWith(toolName + call.function.name)
                        )
                          throw new Error("Provider outcome unknown");
                        toolName += call.function.name;
                      }
                      if (call.function.arguments !== undefined) {
                        if (
                          typeof call.function.arguments !== "string" ||
                          Buffer.byteLength(toolArguments + call.function.arguments) > 8192
                        )
                          throw new Error("Provider outcome unknown");
                        toolArguments += call.function.arguments;
                      }
                    }
                  }
                }
                if (choice.finish_reason === "tool_calls") {
                  if (!peerRoles || toolAction) throw new Error("Provider outcome unknown");
                  const parsed: unknown = JSON.parse(toolArguments);
                  if (
                    !record(parsed) ||
                    Object.keys(parsed).some((key) => key !== "role" && key !== "question") ||
                    !isRole(parsed.role) ||
                    !peerRoles.includes(parsed.role) ||
                    typeof parsed.question !== "string" ||
                    !parsed.question.trim() ||
                    Buffer.byteLength(parsed.question) > 512
                  )
                    throw new Error("Provider outcome unknown");
                  toolAction = { role: parsed.role, question: parsed.question };
                }
              }
              const extension =
                vendor === "groq" && record(value.x_groq) ? value.x_groq.usage : undefined;
              for (const usage of [value.usage, extension]) {
                if (usage === undefined || usage === null) continue;
                // Workers AI emits per-token counters, then a final prompt-inclusive total.
                if (vendor === "cloudflare" && record(usage) && "prompt_tokens" in usage) {
                  if (!finished || usage.prompt_tokens === 0) continue;
                  if (
                    !Number.isSafeInteger(usage.prompt_tokens) ||
                    Number(usage.prompt_tokens) < 1 ||
                    !Number.isSafeInteger(usage.completion_tokens) ||
                    Number(usage.completion_tokens) < 0 ||
                    Number(usage.prompt_tokens) + Number(usage.completion_tokens) !==
                      usage.total_tokens
                  )
                    throw Error("Provider outcome unknown");
                }
                if (
                  !record(usage) ||
                  !Number.isSafeInteger(usage.total_tokens) ||
                  (usage.total_tokens as number) < 0 ||
                  (tokens !== undefined && tokens !== usage.total_tokens)
                )
                  throw new Error("Provider outcome unknown");
                tokens = usage.total_tokens as number;
              }
            }
          }
          throw new Error("Provider outcome unknown");
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      } catch (error) {
        if (error instanceof Rejected) throw error;
        throw new Error("Provider outcome unknown");
      }
    },
  };
}
