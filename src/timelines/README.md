# src/timelines

## Responsibility

Own creative timeline ancestry and reviewed script merges for Layer 11. A script revision, conversation cursor and behavior release remain separate histories. The store owns durable transactions; this module defines the domain rules around forks, comparisons and accepted merges.

## Interface

Callers fork from a committed event cursor, inspect the resulting authorized branch, compare a named source against the target, and request a creator-approved merge of selected script sections. A comparison identifies exact source and target heads, section authors, source revisions and conflicts. Acceptance appends one target revision with both parents. Denied or revoked access, malformed selections and changed heads return a safe denial or conflict; they never partially accept a merge. Exact wire names and review-token shape follow [studio contracts](../studio/README.md).

## Dependencies

Use studio scope and command contracts, script revision types and the existing app/store seams. Do not call providers or import fixtures. Keep cross-branch reads behind current policy and context authorization.

## State and privacy

Persist parent pointers and committed fork cutoffs instead of copying history. Inherit the visible prefix, brief, script, agent pins and approved preferences as of the fork cursor. Do not copy active tasks, credentials, pending approvals or spending authority. Current access restrictions and deletions override historical inheritance. Keep source rooms intact after a merge; no persona, preference, experiment, tool authority or private thread is merged.

## Verification

Cases 11.1–11.5 use public application reads, commands, event feeds, search, session and inspector projections. First red: fork before a later correction and verify the exact visible prefix and inherited state. Include nested cutoffs, sibling markers, revoked sources, stale heads, contradictory edits, duplicate acceptance, restart and exact export. `npm run test:layer -- 11` is pending until the cases are complete; then run `npm test`, `npm run check`, `npm run build`, `npm run test:ui` and `npm run privacy` at the gate.

## Change impact

Recheck [store](../store/README.md), [scripts](../scripts/README.md), [context](../context/README.md), [policy](../policy/README.md), [execution](../execution/README.md), [agents](../agents/README.md), [evolution](../evolution/README.md), [web](../web/README.md), and [tests/11](../../tests/11/README.md) whenever ancestry, current access, branch scheduling or merge approval changes. Requirements: F5 and 11.1–11.5; see [contracts](../../spec/contracts.md) and [the work order](../../spec/11-timelines.md).
