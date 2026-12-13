# src/studio

## Responsibility

Layer 03. Creator command and query contracts.

## Interface

Validate scope, revision, ID and payload. Reject invalid input before persistence.

## Dependencies

Node builtins only.

## State and privacy

Keep opaque identifiers and message text separate. No durable state here.

## Verification

03.1–03.5. Run `npm run test:layer -- 03` and `npm run build`. Run `npm run check` and `npm test`. Reject unauthorized reads and verify restart.

## Change impact

Recheck app, studio, policy, store and tests/03 on contract changes. Verify upgrade and restore on schema changes.

### Wire vocabulary

`parseRequest(unknown)` accepts a closed object shape and produces a canonical request or null. Authority and sender are never request fields. Scope contains project, timeline, room and thread. IDs use 1–128 ASCII letters, digits, underscores or hyphens. Revisions and cursors are safe nonnegative integers.

- `open` returns the initial room scope and durable cursor.
- `post` requires scope, command id, expected cursor and nonblank text. Preserve whitespace and original spelling. Refuse invalid Unicode, embedded NUL and more than 32 KiB UTF-8.
- `read` accepts scope, optional exclusive before cursor and optional limit from 1 to 100.
- `preview` requires scope and event. `delete` additionally requires command id, expected cursor and literal confirm true.
- `backup` takes an absolute destination through the trusted owner API only.

See [contracts.ts](contracts.ts) for result variants. Run `node --experimental-strip-types --test tests/03/validation.test.ts` for boundary cases.

Layer 04 integration with [execution](../execution/README.md) and [web](../web/README.md) requires scoped feed authorization, bounded replay and interruption checks in [04](../../tests/04/README.md).

## Streaming operations

- `capabilities` reports whether a Writer adapter was configured. It does not probe a model.
- `send` uses the same command fields as post, with at most 32,000 UTF-8 bytes and an optional pending task ID in dependsOn. The receipt event is the task ID. A manual post never dispatches work.
- `feed` takes scope and an exclusive after cursor. Apply events in order and advance to the last applied event, not the reported head. The page holds at most 64 events. Conflict requires reloading from zero.
- `pause`, `cancel`, `stop`, `resume` and `confirm` take a task and command fields. `steer` adds replacement text for a subsequent attempt. Interruption can cross unseen batches of that same task. Other mismatches conflict. Confirm only after considering potential duplicate execution. No blanket recovery command exists.
- `read` and deletion cover manual notes. Use the scoped feed for turn inputs, attempts, partial output and terminal events. Generated history has no removal command in this milestone.
- `pauseRoom` and `resumeRoom` use command fields alone. These gate the whole dispatch queue. An active request needs its own stop. Selective task pause blocks that task and dependent work while leaving other work eligible.

Layer 05 · [Agent invitations](../agents/README.md) select scoped sessions and pinned behavior. Addressing never grants access. Recheck attributed history and inspector evidence with [05](../../tests/05/README.md).

A send accepts one to five role names in recipients, a replyTo batch or completion ID and an independent flag. The first invitation event owns the creator message. Other tasks link to it. The receipt covers the entire transaction and returns the last cursor. For an ordinary reply the service quotes only committed batches of the referenced attempt up to that event, limited to 128 batches and 32,000 bytes including direction. Independent replies retain attribution but send only the new direction.

## Studio direction · 06

Direct commands and feed projections carry revision-bound decisions. Recheck with `npm run test:layer -- 06` and `npm test`.

Layer 07 · See [context](../context/README.md) for scoped evidence, revision checks and deletion tests.

Layer 08 · See [script revisions](../scripts/README.md) for approved export, attribution and stale edits.

Layer 09 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

Layer 10 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.
