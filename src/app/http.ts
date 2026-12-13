import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { localPolicy } from "../policy/local.ts";
import type { Result } from "../studio/contracts.ts";

export type LocalTransport = {
  origin: string;
  token: string;
  bootstrap: string;
  close(): Promise<void>;
};

function reply(response: ServerResponse, status: number, result: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  });
  response.end(JSON.stringify(result));
}

async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"] !== "application/json") throw new Error("Invalid JSON");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 262_144) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
  ) as unknown;
}

/** The transport cannot select a profile or bypass the application's command boundary. */
export async function listen(app: {
  execute(request: unknown): Promise<Result>;
}): Promise<LocalTransport> {
  const server = createServer();
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string" || address.address !== "127.0.0.1")
    throw new Error("Loopback binding failed");
  const origin = `http://127.0.0.1:${address.port}`;
  const policy = localPolicy(origin);
  server.on("request", (request, response) => {
    void (async () => {
      if (!policy.trusted(request)) return reply(response, 403, { kind: "error", code: "denied" });
      if (request.method !== "POST" || !["/api", "/bootstrap"].includes(request.url ?? ""))
        return reply(response, 404, { kind: "error", code: "invalid" });
      if (request.url === "/api" && !policy.authorized(request))
        return reply(response, 403, { kind: "error", code: "denied" });
      let input: unknown;
      try {
        input = await body(request);
      } catch {
        return reply(response, 400, { kind: "error", code: "invalid" });
      }
      if (request.url === "/bootstrap") {
        const secret =
          input !== null && typeof input === "object" && "bootstrap" in input
            ? input.bootstrap
            : undefined;
        const session = policy.exchange(request, secret);
        if (!session) return reply(response, 403, { kind: "error", code: "denied" });
        response.setHeader("Set-Cookie", session.cookie);
        return reply(response, 200, { csrf: session.csrf });
      }
      if (input !== null && typeof input === "object" && "op" in input && input.op === "backup")
        return reply(response, 403, { kind: "error", code: "denied" });
      const result = await app.execute(input);
      const status =
        result.kind !== "error"
          ? 200
          : ({ invalid: 400, denied: 403, conflict: 409, unavailable: 503 } as const)[result.code];
      reply(response, status, result);
    })().catch(() => reply(response, 503, { kind: "error", code: "unavailable" }));
  });
  return {
    origin,
    token: policy.token,
    bootstrap: policy.bootstrap,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
