## Responsibility

Reconcile stable sections and attributed proposals. Storage owns transactions. Covers 08.1–08.5. Timeline creation is deferred.

## Interface

Room callers edit hook, body and ending, review proposals against the base, restore or export approved text. Stale writes conflict.

## Dependencies

Typed room actions and immutable revisions only. No publishing or hosted inference.

## State and privacy

Only creators approve. Keep authors, rationale and source IDs separate from spoken text.

## Verification

Run `npm run test:layer -- 08`, `npm test` and `npm run test:ui`. Include concurrent edits and denied export.

## Change impact

Recheck studio, direction, storage, context, browser replay and recovery.

The service accepts proposals from completed Writer and Editor turns. An unchanged section can receive a new proposal after a head change. Editing a section and changing it back still counts as an edit. Restoring appends a revision. Approval names a single saved revision. Export joins its hook, body and ending with one newline separator between sections, preserving interior whitespace.
