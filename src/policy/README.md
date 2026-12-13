# src/policy

## Responsibility

Layer 03. Authenticate the local owner and protect browser requests. Deny by default.

## Interface

`localPolicy(origin)` creates ephemeral, independent bootstrap and headless credentials.
The HTTP adapter checks the peer, exact Host and unambiguous security headers before
using this policy. No browser origin may use the headless bearer credential.

`POST /bootstrap` accepts JSON `{ "bootstrap": "..." }` with the exact service
Origin. A successful one-use exchange sets an HttpOnly, SameSite=Strict session
cookie and returns `{ "csrf": "..." }`. The cookie is scoped to `/`, has no Domain
or persistence attribute, and its name includes the service port. Keep the returned
CSRF value in volatile client memory. No credential is accepted in a URL.

`POST /api` requires either the session cookie, exact Origin and `X-CSRF-Token`, or
an independent `Authorization: Bearer ...` credential without an Origin header.
Both authenticate the single creator and use the same application permissions.
Backup destinations remain exclusive to the trusted in-process application seam.

## Dependencies

Node crypto and HTTP types. The application HTTP adapter owns loopback binding,
bounded JSON decoding, routing and response content types. No frontend exists yet.

## State and privacy

All credentials live only in process memory and expire on restart. No credentials
enter history, logs, URLs or readable browser persistent storage. JSON responses
are non-cacheable, use `nosniff` and a restrictive content security policy. Display
of this text in the future frontend must preserve these inert-content guarantees.

## Verification

`node --experimental-strip-types --test tests/03/http.test.ts` exercises transport
restart, credential renewal, one-use bootstrap, session and CSRF requirements,
separate bearer authorization, foreign and duplicate Host, cross-origin denial,
malformed UTF-8/JSON, bounded bodies and filesystem-operation denial. Actual stored
markup returns unchanged as inert JSON; DOM rendering belongs to Layer 04.

Use `npm run test:layer -- 03 03.3` to select policy cases. Run cumulative Layer 03,
check, build and full tests at the layer gate. Transport isolation tests inject a
recording application; restart and stored-markup tests use the real application.

## Change impact

Recheck app, studio, policy, store and tests/03 on contract changes. Recheck browser
bootstrap, origin, cookies and CSRF at Layer 04. Verify upgrade and restore on
schema changes. The policy grants identity, never arbitrary filesystem access.
