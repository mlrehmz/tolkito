## Responsibility

Reconcile stable sections and attributed proposals. Storage owns transactions. Covers 08.1–08.5 and the script revision rules in 11.3–11.5. Timeline ancestry is owned by [timelines](../timelines/README.md).

## Interface

Room callers edit hook, body and ending, review proposals against the base, restore or export approved text. Timeline callers compare exact source and target heads, select sections, and accept a creator-reviewed merge. The merge appends a target revision with the target parent and a source timeline/revision reference; stale heads conflict.

## Dependencies

Typed room actions and immutable revisions only. No publishing or hosted inference.

## State and privacy

Only creators approve. Keep authors, rationale and source IDs separate from spoken text. Merge revisions preserve source authors and revision IDs for each selected section. Branch acceptance does not merge agent behavior, preferences, experiments, tools or room history.

## Verification

Run `npm run test:layer -- 08` and `npm run test:layer -- 11`, then `npm test` and `npm run test:ui`. Include concurrent edits, denied export, stale source and target heads, revoked sources, duplicate acceptance, restart, restoration and exact export.

## Change impact

Recheck studio, direction, storage, context, [timeline ancestry](../timelines/README.md), browser replay and recovery. See [tests/11](../../tests/11/README.md).

The service accepts proposals from completed Writer and Editor turns. An unchanged section can receive a new proposal after a head change. Editing a section and changing it back still counts as an edit. Restoring appends a revision. Approval names a single saved revision. Export joins its hook, body and ending with one newline separator between sections, preserving interior whitespace.
