# src

## Responsibility

Layers 03–04. Local single-owner room service and streaming browser workspace.

## Interface

Open profile, submit commands and query history through app.

## Dependencies

Node builtins and local modules only.

## State and privacy

One private profile. Local inference is optional. Only the owner configures an endpoint.

## Verification

03.1–03.5. Run `npm run test:layer -- 03` and `npm run build`. Run `npm run check` and `npm test`. Reject unauthorized reads and verify restart.

## Change impact

Recheck app, studio, policy, store and tests/03 on contract changes. Verify upgrade and restore on schema changes.

## Module boundaries

[app](app/README.md) composes the local owner interface and HTTP transport.
[policy](policy/README.md) checks caller credentials before dispatch.
[studio](studio/README.md) validates commands and read requests.
[store](store/README.md) owns the profile and serializes work in one SQLite worker.
The build emits only application modules. No dependency on the comparison labs or study fixtures is allowed.

[execution](execution/README.md) · Schedule one Writer session and one inference slot. Creative planning belongs elsewhere.

[inference](inference/README.md) · Translate bounded Writer input to local llama.cpp chat. Keep scheduling outside.

[web](web/README.md) · Render the Living Room and adjustable reading panels. Keep execution decisions in the service.

[agents](agents/README.md) · Resolve five stable identities, project and timeline sessions, immutable behavior and exact skill revisions.

## Studio direction · 06

Direction owns finite plans and decision rules. Recheck with `npm run test:layer -- 06` and `npm test`.

Layer 07 · See [context](context/README.md) for scoped evidence, revision checks and deletion tests.

Layer 08 · See [script revisions](scripts/README.md) for approved export, attribution and stale edits.

Layer 09 · See [evolution](evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 10 · See [evolution](evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.
