# F1 · Interrupted ending

## Responsibility

Version 1 isolates steering during output (01.1–01.5). No creative quality claims.

## Interface

Writer emits “The bus stopped.” and waits. The creator changes the ending while Critic has unrelated queued work. “Wrong ending.” arrives late. Only the first sentence survives as committed partial output. Opening history dispatches nothing.

## Dependencies

Fixed synthetic text for the [driver](../../../labs/durability/README.md), independent of each engine.

## State and privacy

No real scripts. Reset by starting a fresh test with a new temporary profile.

## Verification

Run `npm run test:layer -- 01` including late delivery, then `npm run check` and `npm test`.

## Change impact

Recheck [Layer 01](../../01/README.md) and future interruption and streaming tests for all engines.
