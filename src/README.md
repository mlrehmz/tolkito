# src

## Responsibility

Layer 03. Local single-owner room service.

## Interface

Open profile, submit commands and query history through app.

## Dependencies

Node builtins and local modules only.

## State and privacy

One private profile, no model or web UI.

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
