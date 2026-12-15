# Synthetic inputs

## Responsibility

Reusable public examples starting with [F1](interruption/README.md). Exclude private profiles and blind evaluation sets.

## Interface

Consumers replay named inputs and check independently written expected outcomes.

## Dependencies

Static data only. No runtime or generated expectations.

## State and privacy

Keep original examples immutable. Reset by discarding the test-owned profile.

## Verification

Run `npm run test:layer -- 01` for interruption and late text, then `npm run check` and `npm test`.

## Change impact

Version changes require rerunning all affected candidate comparisons and [tests](../README.md).
See [F2](context/README.md) for scoped tone and isolation.

Layer 08 · See [script revisions](../../src/scripts/README.md) for approved export, attribution and stale edits.

Layer 09 · See [evolution](../../src/evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 10 · See [evolution](../../src/evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 11 · See [F5 timelines](timelines/README.md) for synthetic fork ancestry, sibling isolation, conflicting edits and merge expectations.
