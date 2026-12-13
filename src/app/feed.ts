import type { ServerResponse } from "node:http";
import type { Result } from "../studio/contracts.ts";

type FeedPage = Extract<Result, { kind: "feed" }>;
export type TransportApplication = { execute(request: unknown): Promise<Result> };

const maximumEvents = 64;
const maximumEventBytes = 262_144;

function valid(page: FeedPage, after: number): boolean {
  if (
    !Number.isSafeInteger(page.cursor) ||
    page.cursor < after ||
    page.events.length > maximumEvents
  )
    return false;
  let previous = after;
  for (const event of page.events) {
    if (
      !Number.isSafeInteger(event.cursor) ||
      event.cursor <= previous ||
      event.cursor > page.cursor ||
      Buffer.byteLength(JSON.stringify(event)) > maximumEventBytes
    )
      return false;
    previous = event.cursor;
  }
  return true;
}

function wait(response: ServerResponse, milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      response.off("close", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    response.once("close", done);
  });
}

/** A slow consumer gets no unbounded transport queue; it reconnects from its last applied ID. */
function drain(response: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      response.off("close", done);
      response.off("drain", done);
      resolve();
    };
    const timer = setTimeout(() => {
      response.destroy();
      done();
    }, 1_000);
    response.once("close", done);
    response.once("drain", done);
  });
}

/** Own bounded delivery only; authorization and committed replay remain application decisions. */
export async function serveFeed(
  app: TransportApplication,
  input: unknown,
  response: ServerResponse,
  authorized: () => boolean,
): Promise<Extract<Result, { kind: "error" }> | undefined> {
  if (
    input === null ||
    typeof input !== "object" ||
    Object.keys(input).sort().join(",") !== "after,scope" ||
    !("after" in input) ||
    !Number.isSafeInteger(input.after) ||
    typeof input.after !== "number" ||
    input.after < 0 ||
    !("scope" in input)
  )
    return { kind: "error", code: "invalid" };
  let after = input.after;
  let page = await app.execute({ op: "feed", scope: input.scope, after });
  if (response.destroyed || response.writableEnded) return undefined;
  if (page.kind === "error") return page;
  if (page.kind !== "feed" || !valid(page, after)) return { kind: "error", code: "unavailable" };
  if (!authorized()) return { kind: "error", code: "denied" };
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  });
  response.flushHeaders();
  while (!response.destroyed && !response.writableEnded && authorized()) {
    for (const event of page.events) {
      if (response.destroyed || response.writableEnded || !authorized()) break;
      if (!response.write(`id: ${event.cursor}\ndata: ${JSON.stringify(event)}\n\n`))
        await drain(response);
      after = event.cursor;
    }
    if (response.destroyed || response.writableEnded || !authorized()) break;
    await wait(response, page.events.length ? 25 : 100);
    if (response.destroyed || response.writableEnded || !authorized()) break;
    const next = await app.execute({ op: "feed", scope: input.scope, after });
    if (next.kind !== "feed" || !valid(next, after)) {
      if (!response.destroyed && !response.writableEnded)
        response.end(
          `event: error\ndata: ${JSON.stringify(next.kind === "error" ? next : { kind: "error", code: "unavailable" })}\n\n`,
        );
      return undefined;
    }
    page = next;
  }
  response.end();
  return undefined;
}
