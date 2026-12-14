# src/app

## Responsibility

Compose the studio, store, inference runtime and policy behind a loopback server.

## Interface

Open profile, submit, snapshot and page by cursor. Return generic denied or conflict errors.

The desktop launcher supplies a session manager to the authenticated `POST /sessions` route. It lists, creates, renames and opens named sessions. The terminal server omits this manager. Each desktop session runs its own app and listener. [Session storage](../../docs/ARCHITECTURE.md#sessions-and-storage) describes the profile boundary.

`POST /inference` handles provider status, catalog reads, selection and usage reconciliation. Startup passes a runtime factory to `openApp` so the store lease and recovery state are known first. A factory-created runtime closes with the app. Callers own the lifetime of directly supplied runtimes.

## Dependencies

Node HTTP, worker store, policy and studio.

## State and privacy

Headless bearer or owner bootstrap into HttpOnly browser session. Never log content or secrets.

## Verification

03.1–03.5. Run `npm run test:layer -- 03` and `npm run build`. Run `npm run check` and `npm test`. Reject unauthorized reads and verify restart.

## Change impact

Recheck app, studio, policy, store and tests/03 on contract changes. Verify upgrade and restore on schema changes.

`openApp(privateDirectory, observe?, provider?, runtime?)` returns the trusted local owner handle.
Call `execute(request)` and await the result. Close the HTTP listener before
`app.close()`. The optional synchronous observer receives only a recognized
operation name or unknown and a result category. A diagnostic sink failure
cannot undo a commit. Requests, credentials, profile locations, identifiers
and user text are excluded.

Use [studio contracts](../studio/README.md) for command fields. Reuse the
original ID and identical request after an interrupted response. Refresh the
room after a stale revision conflict. Clear cached views on denial or deletion.

`listen(app, manage?)` from http.ts returns origin, token, bootstrap and close. It binds
127.0.0.1 on an ephemeral port. Exchange the privately delivered one-use bootstrap
via same-origin POST /bootstrap with JSON `{ "bootstrap": "…" }`. Keep the returned
csrf value in memory and send X-CSRF-Token with the HttpOnly session cookie.
Headless callers instead present the independent bearer token without Origin.
POST /api accepts application/json up to 256 KiB. Backup is in-process only.
A successful request returns 200. Invalid input, denial, revision conflict and
unavailability return 400, 403, 409 and 503 respectively. The compiled service serves the writing workspace at the origin root. See [session and feed](../policy/README.md).

Layer 04 integration with [execution](../execution/README.md) and [web](../web/README.md) requires scoped feed authorization, bounded replay and interruption checks in [04](../../tests/04/README.md).

Layer 05 · [Agent invitations](../agents/README.md) select scoped sessions and pinned behavior. Addressing never grants access. Recheck attributed history and inspector evidence with [05](../../tests/05/README.md).

## Studio direction · 06

Route authenticated direction edits through the room command boundary. Recheck with `npm run test:layer -- 06` and `npm test`.

Layer 07 · See [context](../context/README.md) for scoped evidence, revision checks and deletion tests.

Layer 08 · See [script revisions](../scripts/README.md) for approved export, attribution and stale edits.

Layer 09 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 10 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.
