# src/store

## Responsibility and interface

Layer 03 owns a single private local profile. `openStore(directory)` returns `execute(request)` and `close()`. The app validates the shared studio requests before entry. A dedicated worker owns the room database, including the ownership lease, queries and online backup. No production code imports a lab engine.

The initial persistence operations are `open`, `post`, `read`, `preview`, `delete` and `backup`. `open` returns the one project, initial timeline, room, thread and current commit cursor. `post` atomically records a creator message, ordered event and command receipt. `read` returns ascending visible messages with the snapshot cursor, optionally before an exclusive message cursor. Pages are bounded by the studio validator. `preview` reports the current accessible message copy. `delete` requires confirmation and the expected room revision. `backup` requires a new absolute destination; an existing destination is a conflict.

## Ownership and durability

The profile must be a private directory owned by the current operating-system user; the store refuses symlinks and unsafe directory permissions. A separate SQLite file holds an exclusive transaction for the worker lifetime. A second live owner fails without displacing the first. OS lock release permits reopen after process loss without PID-based takeover races.

The writer requires WAL, FULL synchronization, foreign keys, FTS5 and SQLite >= 3.51.3. Startup checks the actual build and modes. Schema 1 stores project/timeline/room/thread parents, events, receipts, typed causal links and content-free deletion markers. Unsupported schema versions and nonempty unversioned databases are refused without repair. The timeline extension has a separate version marker and takes a private backup before upgrading the profile.

A command receipt and its event commit together. Identical authorized requests return the original receipt even after the head changes. Changed request content conflicts. Scope components must all match before receipt or state disclosure. A deleted message's old post receipt is denied. Deletion command receipts remain replayable. The worker serializes operations and the owner caps pending requests at 128. Closing uses a separate control message and drains accepted work. Backup destination failures leave live edits available. After a live persistence failure new mutations stop; committed history remains readable if storage still permits it. No payloads or profile paths are logged.

## Backup, restore and deletion

A successful online backup is itself a separately openable profile directory. A private staging directory and a no-overwrite hard link publish a complete image. The destination filesystem must support hard links. The image records its exact source scope and source path inside committed metadata, with a recovery hold for future execution. The caller verifies restoration through the same application reads. The live profile is never replaced or erased.

Restore requires the original source profile and any restore ancestors to remain readable at their recorded paths. Before each restored read or action, the worker reads source deletion markers in a read-only transaction, verifies source identity and redacts corresponding local payloads. Missing or replaced sources fail closed. This deliberately favors deletion enforcement over standalone portable restores. Restored profiles expose open, read, scoped feed and read-only capabilities. Make edits and new backups through the original owner. Do not move or discard the source before planning a separate recovery policy.

Preview counts the active message and warns about possible backup retention. Deletion removes message fingerprints and active message payloads and retains content-free causal markers. It also invalidates future reads in already open restored profiles. Prior returned objects cannot be recalled from a caller. SQLite pages, WAL files and backup bytes may retain historical content; this is logical content deletion, not secure disk erasure. There are no hosted providers or derived indexes in this layer.

## Verification and change impact

`npm run test:layer -- 03` covers restart, concurrent idempotency, stale and foreign scope rejection, stable paging, exclusive ownership, a real process kill before COMMIT, injected SQLITE_FULL, backup restoration, live deletion propagation and refusal of incompatible schemas or missing/replaced restore sources. Fault injection lives only in disposable subprocess test preloads, never in application options or HTTP requests. The tests assert outcomes through `openApp`; direct fixture SQL only constructs incompatible schemas.

Run `npm run check`, `npm test` and `npm run build`. Scope, sequence, receipt or deletion changes require app/studio/policy/transport replay regression checks. Schema changes require restart, incompatible-upgrade and separate-restore checks. Execution must honor the stored recovery hold. No inference, dispatch queue or frontend belongs here.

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

## Layer 11 · Timeline persistence · in progress

`branches` stores each timeline's parent, committed fork cutoff and earliest supported cursor. The first Layer 11 startup of a legacy profile creates a closed pre-upgrade SQLite image and applies the versioned `timelineSchema` extension marker in one transaction. Earlier events lack historical brief, preference and agent-pin checkpoints, so cutoffs before the recorded earliest supported cursor are denied rather than assigned fabricated inherited state. The core profile `user_version` remains unchanged.

`forkState` captures branch checkpoints for script, brief/direction, memory and agent pins. `branchData` stores branch-local projections. `fork` uses parent pointers and a cutoff; it does not copy room events or active work. `compare` produces a scoped read-only view and short-lived review token. `merge` rechecks source and target heads, branch access and exact script content inside the caller's transaction, appends one attributed two-parent script revision and records its event receipt atomically. Project allowance and scheduler state remain shared across branches.

`revokeTimeline` removes the branch and its descendants from the active catalog, clears their local state, and invalidates derived merged script content. Restored profiles reconcile source-branch revocations before returning reads. The focused regression confirms an approved merged export is withdrawn from a restored root backup. The Layer 11 gate remains in progress until cumulative, browser, privacy and other exit checks pass; see [timeline tests](../../tests/11/README.md) and the [timeline domain](../timelines/README.md).

## Queue and withdrawal guarantees

The worker counts actual assignments after routing inside the command transaction. A multi-agent mention can create several assignments. A workspace status reply takes no queue slot. The project-wide ceiling is 128 outstanding assignments. When the shared generation allowance runs out, the scheduler marks queued turns stale and rejects new generation requests. Status remains available.

Withdrawal follows both parents of merged revisions across timelines. The store clears affected revisions, approvals, proposals and historical script checkpoints. It walks recorded generation inputs in commit order to invalidate outputs that used those revisions and replies that quoted those outputs. Active requests are fenced before cancellation. Creator-authored copies outside recorded provenance and files already exported to disk require separate handling.

## Conversation and collaboration

The composer keeps the latest direct recipient. Explicit replies select their author, and the opt-in follow-up lookup skips operational status messages. A provider length stop retains the partial output and confirmed usage. Continuing a direct reply quotes its last committed batch. A partial studio contribution cannot advance the plan.

Only a dependent stage in an approved plan can request a consultation. The scheduler reserves room for the peer response and the original contributor's return, with one consultation per plan. Independent proposals stay separate. The store records the peer's question and answer, then supplies that evidence to downstream stages with a dependency on the consulted contribution.
