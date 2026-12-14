import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { localPolicy } from "../policy/local.ts";
import { serveFeed, type TransportApplication } from "./feed.ts";

export type LocalTransport = {
  origin: string;
  token: string;
  bootstrap: string;
  revoke(): void;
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
export async function listen(
  app: TransportApplication & { inference?(input: unknown): Promise<unknown> },
  manage?: (input: unknown) => Promise<unknown>,
): Promise<LocalTransport> {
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
  const feeds = new Set<ServerResponse>();
  server.on("request", (request, response) => {
    void (async () => {
      if (!policy.trusted(request)) return reply(response, 403, { kind: "error", code: "denied" });
      const assets: Record<string, [string, string]> = {
        "/": ["index.html", "text/html; charset=utf-8"],
        "/conversations.js": ["conversations.js", "text/javascript; charset=utf-8"],
        "/inspector.js": ["inspector.js", "text/javascript; charset=utf-8"],
        "/direction.js": ["direction.js", "text/javascript; charset=utf-8"],
        "/evolution.js": ["evolution.js", "text/javascript; charset=utf-8"],
        "/evaluation.js": ["evaluation.js", "text/javascript; charset=utf-8"],
        "/memory.js": ["memory.js", "text/javascript; charset=utf-8"],
        "/script.js": ["script.js", "text/javascript; charset=utf-8"],
        "/layout.js": ["layout.js", "text/javascript; charset=utf-8"],
        "/stream.js": ["stream.js", "text/javascript; charset=utf-8"],
        "/models.js": ["models.js", "text/javascript; charset=utf-8"],
        "/mentions.js": ["mentions.js", "text/javascript; charset=utf-8"],
        "/room.js": ["room.js", "text/javascript; charset=utf-8"],
        "/transfers.js": ["transfers.js", "text/javascript; charset=utf-8"],
        "/workspace.js": ["workspace.js", "text/javascript; charset=utf-8"],
        "/tokens.css": ["tokens.css", "text/css; charset=utf-8"],
        "/workspace.css": ["workspace.css", "text/css; charset=utf-8"],
        "/panels.css": ["panels.css", "text/css; charset=utf-8"],
        "/room.css": ["room.css", "text/css; charset=utf-8"],
      };
      const asset = assets[request.url ?? ""];
      if (request.method === "GET" && asset) {
        try {
          const content = await readFile(new URL(`../web/${asset[0]}`, import.meta.url));
          response.writeHead(200, {
            "Content-Type": asset[1],
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
          });
          return response.end(content);
        } catch {
          return reply(response, 404, { kind: "error", code: "invalid" });
        }
      }
      if (
        request.method !== "POST" ||
        !["/api", "/sessions", "/inference", "/bootstrap", "/session", "/feed"].includes(
          request.url ?? "",
        )
      )
        return reply(response, 404, { kind: "error", code: "invalid" });
      if (request.url === "/session") {
        const csrf = policy.resume(request);
        return reply(
          response,
          csrf ? 200 : 403,
          csrf ? { csrf } : { kind: "error", code: "denied" },
        );
      }
      if (request.url !== "/bootstrap" && !policy.authorized(request))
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
      if (request.url === "/sessions") {
        if (!manage) return reply(response, 404, {});
        try {
          return reply(response, 200, await manage(input));
        } catch {
          return reply(response, 400, {});
        }
      }
      if (request.url === "/inference") {
        if (!app.inference) return reply(response, 404, { kind: "error", code: "unavailable" });
        return reply(response, 200, await app.inference(input));
      }
      if (request.url === "/feed") {
        if (feeds.size >= 8) return reply(response, 503, { kind: "error", code: "unavailable" });
        feeds.add(response);
        response.once("close", () => feeds.delete(response));
        const result = await serveFeed(app, input, response, () => policy.authorized(request));
        if (result) {
          feeds.delete(response);
          reply(
            response,
            ({ invalid: 400, denied: 403, conflict: 409, unavailable: 503 } as const)[result.code],
            result,
          );
        }
        return;
      }
      if (input !== null && typeof input === "object" && "op" in input && input.op === "backup")
        return reply(response, 403, { kind: "error", code: "denied" });
      const result = await app.execute(input);
      const status =
        result.kind !== "error"
          ? 200
          : ({ invalid: 400, denied: 403, conflict: 409, unavailable: 503 } as const)[result.code];
      reply(response, status, result);
    })().catch(() => {
      if (response.headersSent) response.destroy();
      else reply(response, 503, { kind: "error", code: "unavailable" });
    });
  });
  return {
    origin,
    token: policy.token,
    bootstrap: policy.bootstrap,
    revoke() {
      policy.revoke();
      for (const feed of feeds) {
        if (feed.headersSent) feed.end();
        else reply(feed, 403, { kind: "error", code: "denied" });
      }
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
