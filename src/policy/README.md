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

`POST /api` and `POST /feed` require the session cookie, exact Origin and `X-CSRF-Token`, or
an independent `Authorization: Bearer ...` credential without an Origin header.
Both authenticate the single creator and use the same application permissions.
Backup destinations remain exclusive to the trusted in-process application seam.

`POST /session` accepts no secret or command. It requires the existing session
cookie and exact Origin and returns `{ "csrf": "..." }` so a reloaded page can
recover its volatile proof. It denies bearer credentials and never reissues a
session. Cross-origin pages cannot read this response. `revoke()` permanently
invalidates the current process credentials; the transport closes open feeds,
including subscriptions still awaiting their first application result.

The fetch-based SSE wire operation is `POST /feed` with JSON `{ "scope": {...},
"after": 12 }`. Every committed event has `id: <cursor>` and one JSON `data:` line.
Resume after the last applied event, ignoring already applied IDs. An invalid
cursor returns HTTP 409 before streaming; a later conflict uses an SSE `error`
event with `{ "kind": "error", "code": "conflict" }` and closes. Fetch a new
scoped snapshot before reconnecting. Denial similarly closes the feed without
revealing inaccessible content. Disconnecting the feed never cancels work.

Delivery permits eight concurrent subscriptions, at most 64 events per page and
256 KiB per encoded event. It polls serially (25 ms after activity, 100 ms idle),
obeys writable backpressure, and disconnects after one second without drain.
There is no separate unbounded event queue. Slow clients replay committed state
after their last applied ID; commands retain a separate path when feeds are full.

## Dependencies

Node crypto and HTTP types. The application HTTP adapter owns loopback binding,
bounded JSON decoding, routing and response content types. Fixed same-origin
GET routes serve `/`, `/room.js` and `/room.css`; the compiled build supplies the
JavaScript asset. Query-bearing routes and arbitrary filesystem paths are denied.

## State and privacy

All credentials live only in process memory and expire on restart. No credentials
enter history, logs, URLs or readable browser persistent storage. JSON responses
are non-cacheable and use `nosniff`. The room shell permits only same-origin
scripts, styles and connections, with no inline scripts, frames or base override.
Generated and imported text remains inert content in the browser.

## Verification

`node --experimental-strip-types --test tests/03/http.test.ts` exercises transport
restart, credential renewal, one-use bootstrap, session and CSRF requirements,
separate bearer authorization, foreign and duplicate Host, cross-origin denial,
malformed UTF-8/JSON, bounded bodies and filesystem-operation denial. Actual stored
markup returns unchanged as inert JSON; DOM rendering belongs to Layer 04.

`node --experimental-strip-types --test tests/04/http.test.ts` covers replay,
reconnection, invalid cursors, scoped denial, global revocation (including the
first-page race), session recovery, fixed assets and subscription limits through
the public HTTP seam. The browser suite verifies the compiled JavaScript asset.

Use `npm run test:layer -- 03 03.3` to select policy cases. Run cumulative Layer 03,
check, build and full tests at the layer gate. Transport isolation tests inject a
recording application; restart and stored-markup tests use the real application.

## Change impact

Recheck app, studio, policy, store and tests/03 on contract changes. Recheck browser
bootstrap, origin, cookies and CSRF at Layer 04. Verify upgrade and restore on
schema changes. The policy grants identity, never arbitrary filesystem access.

Layer 04 integration with [execution](../execution/README.md) and [web](../web/README.md) requires scoped feed authorization, bounded replay and interruption checks in [04](../../tests/04/README.md).

Layer 05 · [Agent invitations](../agents/README.md) select scoped sessions and pinned behavior. Addressing never grants access. Recheck attributed history and inspector evidence with [05](../../tests/05/README.md).

## Studio direction · 06

Mode changes cannot grant tools or lift required confirmations. Recheck with `npm run test:layer -- 06` and `npm test`.

Layer 07 · See [context](../context/README.md) for scoped evidence, revision checks and deletion tests.

Layer 09 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 10 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.
