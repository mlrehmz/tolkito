import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export type BrowserSession = { cookie: string; csrf: string };
export type LocalPolicy = {
  token: string;
  bootstrap: string;
  trusted(request: IncomingMessage): boolean;
  exchange(request: IncomingMessage, secret: unknown): BrowserSession | undefined;
  resume(request: IncomingMessage): string | undefined;
  authorized(request: IncomingMessage): boolean;
  revoke(): void;
};

function equal(actual: unknown, expected: string): boolean {
  if (typeof actual !== "string") return false;
  const bytes = Buffer.from(actual);
  const target = Buffer.from(expected);
  return bytes.length === target.length && timingSafeEqual(bytes, target);
}

/** Ephemeral owner credentials. Never persist these or include them in diagnostics. */
export function localPolicy(origin: string): LocalPolicy {
  const token = randomBytes(32).toString("base64url");
  const bootstrap = randomBytes(32).toString("base64url");
  const host = new URL(origin).host;
  let unused = true;
  let revoked = false;
  const session = randomBytes(32).toString("base64url");
  const csrf = randomBytes(32).toString("base64url");
  const cookieName = `tolkito_${new URL(origin).port}`;
  const browserSession = (request: IncomingMessage): boolean => {
    const cookies = request.headers.cookie?.split(";").map((value) => value.trim()) ?? [];
    return (
      !revoked &&
      !unused &&
      request.headers.origin === origin &&
      cookies.filter((value) => value.startsWith(`${cookieName}=`)).length === 1 &&
      cookies.some((value) => equal(value, `${cookieName}=${session}`))
    );
  };
  return {
    token,
    bootstrap,
    trusted(request) {
      const single = ["host", "origin", "authorization", "cookie", "x-csrf-token"].every(
        (name) => (request.headersDistinct[name]?.length ?? 0) <= 1,
      );
      return (
        single && request.socket.remoteAddress === "127.0.0.1" && request.headers.host === host
      );
    },
    exchange(request, secret) {
      if (revoked || !unused || request.headers.origin !== origin || !equal(secret, bootstrap))
        return undefined;
      unused = false;
      return { cookie: `${cookieName}=${session}; Path=/; HttpOnly; SameSite=Strict`, csrf };
    },
    resume(request) {
      return request.headers.authorization === undefined && browserSession(request)
        ? csrf
        : undefined;
    },
    authorized(request) {
      if (revoked) return false;
      if (request.headers.authorization !== undefined) {
        // Browser origins cannot use the independent headless credential.
        return (
          request.headers.origin === undefined &&
          equal(request.headers.authorization, `Bearer ${token}`)
        );
      }
      return browserSession(request) && equal(request.headers["x-csrf-token"], csrf);
    },
    revoke() {
      revoked = true;
    },
  };
}
