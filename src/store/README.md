# src/store

## Responsibility and interface

Layer 03 owns a single private local profile. `openStore(directory)` returns `execute(request)` and `close()`. The app validates the shared studio requests before entry. A dedicated worker owns all synchronous SQLite calls, including the ownership lease, queries and online backup. No production code imports a lab engine.

Wire operations are `open`, `post`, `read`, `preview`, `delete` and `backup`. `open` returns the one project, initial timeline, room, thread and current commit cursor. `post` atomically records a creator message, ordered event and command receipt. `read` returns ascending visible messages with the snapshot cursor, optionally before an exclusive message cursor. Pages are bounded by the studio validator. `preview` reports the current accessible message copy. `delete` requires confirmation and the expected room revision. `backup` requires a new absolute destination; an existing destination is a conflict.

## Ownership and durability

The profile must be a private directory owned by the current operating-system user; the store refuses symlinks and unsafe directory permissions. A separate SQLite file holds an exclusive transaction for the worker lifetime. A second live owner fails without displacing the first. OS lock release permits reopen after process loss without PID-based takeover races.

The writer requires WAL, FULL synchronization, foreign keys, FTS5 and SQLite >= 3.51.3. Startup checks the actual build and modes. Schema 1 stores project/timeline/room/thread parents, events, receipts, typed causal links and content-free deletion markers. Unsupported schema versions and nonempty unversioned databases are refused without repair. No upgrade migration currently exists; a future migration must back up before changing existing schema and retain this persistence suite.

A command receipt and its event commit together. Identical authorized requests return the original receipt even after the head changes. Changed request content conflicts. Scope components must all match before receipt or state disclosure. A deleted message's old post receipt is denied. Deletion command receipts remain replayable. The worker serializes operations and the owner caps pending requests at 128. Closing uses a separate control message and drains accepted work. Backup destination failures leave live edits available. After a live persistence failure new mutations stop; committed history remains readable if storage still permits it. No payloads or profile paths are logged.

## Backup, restore and deletion

A successful online backup is itself a separately openable profile directory. A private staging directory and a no-overwrite hard link publish a complete image. The destination filesystem must support hard links. The image records its exact source scope and source path inside committed metadata, with a recovery hold for future execution. The caller verifies restoration through the same application reads. The live profile is never replaced or erased.

Restore requires the original source profile and any restore ancestors to remain readable at their recorded paths. Before each restored read or action, the worker reads source deletion markers in a read-only transaction, verifies source identity and redacts corresponding local payloads. Missing or replaced sources fail closed. This deliberately favors deletion enforcement over standalone portable restores. Restored profiles expose open, read, scoped feed and read-only capabilities. Make edits and new backups through the original owner. Do not move or discard the source before planning a separate recovery policy.

Preview counts the active message and warns about possible backup retention. Deletion removes message fingerprints and active message payloads and retains content-free causal markers. It also invalidates future reads in already open restored profiles. Prior returned objects cannot be recalled from a caller. SQLite pages, WAL files and backup bytes may retain historical content; this is logical content deletion, not secure disk erasure. There are no hosted providers or derived indexes in this layer.

## Verification and change impact

`npm run test:layer -- 03` covers restart, concurrent idempotency, stale and foreign scope rejection, stable paging, exclusive ownership, a real process kill before COMMIT, injected SQLITE_FULL, backup restoration, live deletion propagation and refusal of incompatible schemas or missing/replaced restore sources. Fault injection lives only in disposable subprocess test preloads, never in application options or HTTP requests. The tests assert outcomes through `openApp`; direct fixture SQL only constructs incompatible schemas.

Run `npm run check`, `npm test` and `npm run build`. Scope, sequence, receipt or deletion changes require app/studio/policy/transport replay regression checks. Schema changes require restart, incompatible-upgrade and separate-restore checks. Execution must honor the stored recovery hold when introduced. No inference, dispatch queue or frontend belongs here.

Layer 04 integration with [execution](../execution/README.md) and [web](../web/README.md) requires scoped feed authorization, bounded replay and interruption checks in [04](../../tests/04/README.md).

## Durable turns

Schema 1 also stores bounded task metadata and typed events. No DDL change or migration is required. Only unfinished tasks occupy the 128 task slots. A single worker accepts 120 ordinary operations with eight additional places reserved for controls and execution writes. Pending controls precede ordinary reads. All replay derives from committed events. A recovery image remains read-only. Opening a live profile converts inherited queues to held and active attempts to uncertain before it reports ready. See [turn checks](../../tests/04/README.md).

When a source deletion redacts a visible recovery note, the same transaction appends one content-free deletion event. This advances the image cursor for reconnecting readers. Absent and already redacted notes produce no events.

Layer 05 · [Agent invitations](../agents/README.md) select scoped sessions and pinned behavior. Addressing never grants access. Recheck attributed history and inspector evidence with [05](../../tests/05/README.md).

## Studio direction · 06

Commit plan changes and dispatch reservations with room events. Recheck with `npm run test:layer -- 06` and `npm test`.

Layer 07 · See [context](../context/README.md) for scoped evidence, revision checks and deletion tests.

Layer 08 · See [script revisions](../scripts/README.md) for approved export, attribution and stale edits.

Script commands commit the latest projection and a receipt in one transaction. Each revision keeps its own parent, decision or output reference, author, exact sections and rationale. The projection is capped at 240,000 serialized bytes so it fits a single feed event. A rejected write leaves the previous projection intact. Removing source evidence also clears dependent generated sections and their approvals.

Layer 09 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 10 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.
