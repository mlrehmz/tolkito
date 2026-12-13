# Layer 01 contract

## Responsibility

Run E3 against each candidate without inspecting implementation tables. No physical power-loss claims.

## Interface

Use the [driver](../../labs/durability/README.md) and a parent-side request ledger. Stop only at explicit child barriers before or after commit, reopen and compare public observations with hand-written expectations.

## Dependencies

Node test runner, the lab and [F1](../fixtures/interruption/README.md). No external services.

## State and privacy

Temporary synthetic profiles only. Await child exit before reopening or cleanup.

## Verification

Run `npm run test:layer -- 01`, `npm run check`, `npm test`. First prove 01.1 recovers one sentence. Exercise missed delivery and duplicate completion (01.2), late output and selective recovery (01.3), lost acknowledgment (01.4), slow replay, duplicate submission and unavailable storage (01.5).

Select an individual case with `npm run test:layer -- 01 01.2`. The selector
matches the exact case ID followed by a space. Add tests directly under a
two-digit layer directory using the suffix `.test.ts`. Each test observes
[the public scenario driver](../../labs/durability/driver.ts).

## Change impact

Port accepted scenarios into service and browser tests when those interfaces exist.
