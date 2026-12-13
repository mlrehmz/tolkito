import type { FeedEvent, Scope } from "../studio/contracts.js";
export async function follow({
  scope,
  cursor,
  signal,
  csrf,
  onEvent,
  onReady,
  onInvalid,
}: {
  scope: Scope;
  cursor: number;
  signal: AbortSignal;
  csrf: string;
  onEvent(event: FeedEvent): void;
  onReady(): void;
  onInvalid(): void;
}) {
  const response = await fetch("/feed", {
    method: "POST",
    headers: { "content-type": "application/json", "x-csrf-token": csrf },
    body: JSON.stringify({ scope, after: cursor }),
    signal,
  });
  if (!response.ok || !response.body) {
    if (response.status === 409 || response.status === 400) {
      onInvalid();
      throw new Error("Reload required");
    }
    throw new Error(response.status === 403 ? "denied" : "unavailable");
  }
  onReady();
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) throw new Error("Feed ended");
      buffer += decoder.decode(part.value, { stream: true }).replaceAll("\r\n", "\n");

      for (;;) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary < 0) {
          if (buffer.length > 262144) throw new Error("Feed frame too large");
          break;
        }
        if (boundary > 262144) throw new Error("Feed frame too large");
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        if (frame.split("\n").includes("event: error")) {
          const fault = JSON.parse(data) as { code?: string };
          if (fault.code === "conflict") onInvalid();
          throw new Error(fault.code === "denied" ? "denied" : "Feed unavailable");
        }
        onEvent(JSON.parse(data) as FeedEvent);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
