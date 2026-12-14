# Verification

## Responsibility

Deterministic public contract checks. [Layer 01](01/README.md) owns recovery and interruption.

## Interface

Run from the root. Missing cases and failed assertions must fail the command.

## Dependencies

Node test runner and [fixtures](fixtures/README.md). No live providers or hidden database queries.

## State and privacy

Each case owns a temporary directory and its child. Never interrupt other processes.

## Verification

Run `npm run test:layer -- 01` for process loss and storage faults, then `npm run check` and `npm test`.

## Change impact

Keep [lab](../labs/README.md) seams and fixture expectations synchronized with case selection.
See [Layer 02](02/README.md) for retrieval and workspace review.
See [03](03/README.md) for local service coverage.

[04](04/README.md) · Exercise streaming, interruption and recovery through the real application. No live inference.

[05](05/README.md) · Verify addressed turns and attribution with isolated profiles and scripted loopback requests.

## Studio direction · 06

06 exercises direction through commands, feed, scripted inference and Chromium. Recheck with `npm run test:layer -- 06` and `npm test`.

Layer 07 · See [context](07/README.md) for scoped evidence, revision checks and deletion tests.

Layer 08 · See [script revisions](../src/scripts/README.md) for approved export, attribution and stale edits.

Layer 09 · See [evolution](../src/evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 10 · See [evolution](../src/evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 11 · See [timelines](../src/timelines/README.md) for fork cutoffs, branch isolation, reviewed script merges and attribution. Cases are pending implementation; no live inference is required.
