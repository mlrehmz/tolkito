# Bounded studio direction

## Responsibility

06.1–5 cover the creator brief, validated Shorts plan, sealed proposals, finite debate and approvals. Script changes remain suggestions.

## Interface

Use the application’s direct command and scoped feed. Check revision-bound decisions, repair failures, manual fallback, dispatch reasons and terminal limits.

## Dependencies

Pure planning uses role contracts. Integration tests use disposable profiles, scripted local inference and the browser harness.

## State and privacy

The room owns revision history and reservations across restarts. Independent speakers receive the frozen brief, role instructions and the same creator-authored instructions/preferences. Retrieved notes, examples and peer drafts stay excluded until a dependent stage is authorized. A memory edit invalidates stale work before another attempt. Never put project text in diagnostics.

## Verification

Run `npm run test:layer -- 06` (append `06.2` for malformed plans), `npm test`, `npm run check` and `npm run test:ui`.

## Change impact

Recheck store recovery, scheduler, role attribution, approvals and room rendering together.

## Command contract

Send `{op:"direct", id, scope, expected, action}` through the [application](../app/README.md). A receipt acknowledges the write. Read the latest `direction` snapshot from the ordered feed. The decision ID changes when its inputs change. One decision can be pending because the studio advances one stage at a time.

- [Actions and snapshots](types.ts) cover brief, propose, plan, template, mode, accept, reject, discuss, issue, invite, subscribe, respond and resolve. A brief uses four nonempty fields of at most 1024 UTF-8 bytes each. The initial generation limit is 1–32.
- Start from the current plan array. Edit deliverables and criteria or add earlier prerequisites. Keep IDs, owners, tool restrictions and single-attempt limits. The optional followup can be removed together with its dependency on the decision step. The service records the proposal and reason, then allows two repairs. Use the template or a direct assignment if repairs fail.
- A creator can submit a scoped subscription, volunteer, coaching or challenge invitation. A specialist uses an existing role, no tools and a deadline of five minutes for one attempt. Repeated open invitations for the same role and issue coalesce. Two direct turns yield to one waiting studio turn.
- Revisions retain unchanged completed prerequisites. Each reservation is permanent for the room, including direct assignments after the first brief. Confirming an uncertain stage releases its hold without reissuing it. Use a new approved plan to try again.

An optional Director proposal needs explicit planning approval. Malformed JSON or an invalid graph consumes one attempt. A valid graph returns to brief review, including in autonomous mode. A stage subscription invites its participant once when the named output commits. A challenge or coaching response cites the chosen completed output. A line beginning with `Volunteer:` offers an investigation for creator approval. No offer is shared before both independent proposals complete.

A specialist deadline requests cancellation. If the provider ignores cancellation, the slot remains occupied until it stops. Missing termination evidence requires confirmation. Similarity warnings use case, whitespace and punctuation normalization. This check does not evaluate semantic equivalence.

Layer 08 · See [script revisions](../scripts/README.md) for approved export, attribution and stale edits.

### Team planning

Keep the Shorts template as a fallback. A distinct team-planning action obtains a finite graph from the Director, validates known role identities, roots, deadlines implied by the existing runner, dependencies and budget, then presents it for creator approval. Preserve the independent Writer and Critic proposals. A dependent stage can request a peer through a typed action and resume only after the peer returns. The plan approves the scope, and the scheduler owns dispatch, recovery and event receipts.
