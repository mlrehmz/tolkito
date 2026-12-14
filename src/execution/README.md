# execution

## Responsibility

Schedule addressed agent turns through one inference slot per room. Creative planning belongs elsewhere.

## Interface

The app queues, claims, stops and selectively resumes tasks. Reject stale attempts and hold uncertain dispatches.

## Dependencies

Store operations and inference port.

## State and privacy

Persist intent, immutable generation references, batches and outcomes in the profile. Restart holds unfinished work.

## Verification

04.1–04.2, late batch after steering. `npm run test:layer -- 04` and `npm run test:ui`. Run `npm run check` and `npm test`.

## Change impact

Recheck app, studio, store replay, execution, browser and tests/04 together when feed or lifecycle contracts change.

The scheduler coalesces wakeups. The worker records the running attempt and its generation before the adapter sees the prompt. A 50 ms timer or completion drains text through a serialized write chain. A duplicate sequence has no effect. A gap stops publication and leaves an unknown outcome. A stop receipt only signals the attempt that predates it. A transport abort cannot prove provider termination. Confirmation preserves a committed stop, pause or cancellation. An unknown attempt without such an instruction may be retried after explicit risk acceptance.

Layer 05 · [Agent invitations](../agents/README.md) select scoped sessions and pinned behavior. Addressing never grants access. Recheck attributed history and inspector evidence with [05](../../tests/05/README.md).

## Studio direction · 06

Plan attempts share the single local slot and cancellation path. Recheck with `npm run test:layer -- 06` and `npm test`.

Layer 07 · See [context](../context/README.md) for scoped evidence, revision checks and deletion tests.

Layer 09 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 10 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.
