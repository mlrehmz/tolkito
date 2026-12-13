# tests/03

## Responsibility

Layer 03. Exercise the application through public interfaces.

## Interface

Restart a saved room, repeat a command, deny foreign access, page under writes and verify restore.

## Dependencies

Node test, temporary profiles, app entry point.

## State and privacy

Only disposable synthetic content. No credentials in output.

## Verification

03.1–03.5. Run `npm run test:layer -- 03` and `npm run build`. Run `npm run check` and `npm test`. Reject unauthorized reads and verify restart.

## Change impact

Recheck app, studio, policy, store and tests/03 on contract changes. Verify upgrade and restore on schema changes.

## Focused runs

`npm run test:layer -- 03 03.1` exercises restart in process and over HTTP.
Use 03.2 for command identity, 03.3 for transport policy, 03.4 for paging and
ownership, and 03.5 for storage failures, removal and diagnostics.
The browser-session test in clients.test.ts uses HTTP with an explicit cookie
and CSRF header. It shares a profile with a separate headless caller.
Use disposable directories for every run. Never seed tests with live room data.
