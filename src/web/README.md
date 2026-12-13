# web

## Responsibility

Layer 04. Render the Living Room and adjustable reading panels. Keep execution decisions in the service.

## Interface

Creator sends commands and follows scoped snapshots and SSE. Show offline state and reload invalid cursors.

## Dependencies

Browser APIs and studio wire types.

## State and privacy

Only preferences may persist locally. Keep access proofs in memory and render inert text.

## Verification

04.5, keyboard interruption during streaming. `npm run test:layer -- 04` and `npm run test:ui`. Run `npm run check` and `npm test`.

## Change impact

Recheck app, studio, store replay, execution, browser and tests/04 together when feed or lifecycle contracts change.

The controller in room.ts maps user actions to studio commands and reduces committed FeedEvent values to text and controls in cursor order. stream.ts accepts scope, applied cursor, volatile proof, abort signal and callbacks. It has no DOM dependency. layout.ts takes the workspace and typed element resolver and returns a layout refresh function. Its panel and typography controls are session-local. Restyle the HTML and CSS without changing the wire format. Keep element IDs or adapt the resolver. Scripted responses exist only in the browser harness.

Choose Redirect to replace a turn's instruction with the text in the composer. Stopping preserves committed text. After a transport loss check the previous request before resolving uncertainty. Resume starts a new attempt. A held queue and an individually paused turn are independent.

Layer 05 · [Agent invitations](../agents/README.md) select scoped sessions and pinned behavior. Addressing never grants access. Recheck attributed history and inspector evidence with [05](../../tests/05/README.md).

conversations.ts owns one in-memory draft, reply target, search and scroll position per role view. inspector.ts renders per-attempt evidence from committed events. The timeline and authorization boundary remain unchanged when switching views. Missing timing or usage on older events is shown as unavailable.

## Studio direction · 06

Render the current brief and pending decision with inline controls. Recheck with `npm run test:layer -- 06` and `npm test`.

`direction.ts` projects the committed brief, plan, mode, spend and pending decision. Its collapsible controls retain an unsent brief while new room events arrive. Pending Preview, Accept, Reject and Discuss stay visible when the brief is collapsed. Brief refinements keep the original generation limit. Manual plan JSON, the Shorts template, bounded invitations, material issues and manual decisions use the same command envelope as conversation actions. Server validation remains authoritative; offline, read-only and in-flight states disable mutations. `node tests/06/ui.cjs` exercises the built local service with a scripted provider.

At the brief gate, asking the Director for a plan opens a separate planning approval before spending. Participation controls use the service's `canInvite` projection. Choose a named stage to subscribe after it completes or respond to completed work; proposed investigations require an explicit creator click. Studio attempts use plan revisions for changed work: Redirect is unavailable and a previously run attempt cannot Resume.

Layer 07 · See [context](../context/README.md) for scoped evidence, revision checks and deletion tests.

Layer 08 · See [script revisions](../scripts/README.md) for approved export, attribution and stale edits.

`script.ts` keeps exact section text, unsaved edits and their revision base in persistent
textareas. Committed updates refresh untouched fields without replacing local changes.
Choose a section to save; reasons and completed Writer or Editor event sources remain
visible in version history and inline proposal comparisons. Stale proposals require
an explicit offer against the current revision, followed by another review. Discuss
addresses the Editor with a link to the completed source. Loading a historical revision
only changes the local editor; Restore saves a new revision. Approval requires a clean
editor, and export selects an approved immutable revision through the service.

The script workspace scrolls independently of room history. Panel visibility and resize
retain its DOM, text selection and scroll position. Local drafts never persist in browser
storage. Run `node tests/08/ui.cjs` after a build for the scripted two-tab journey.

Layer 09 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.

`evolution.ts` owns the creator's explicit Behavior experiments panel. Opening or
refreshing fetches metadata through `experiments`; ordinary feed invalidations and
command receipts only mark that metadata stale. Completed production event IDs can
be recorded as task observations and attributed authors; proposal evidence selects
recorded observation source IDs. The proposal form pins the exact stable revision,
shows its manifest, and records a removal or replacement, falsifiable gain,
counterexample, risk, protected traits, context budget and bounded paired plan.
Saved proposals remain inert until exact experiment authorization and a separate
local run. Protected persona approval is explicit. Results remain sealed; no output,
blind judgment or promotion controls exist in Layer 09. Refresh preserves form drafts.

`node tests/09/ui.cjs` exercises this boundary in real Chromium with a local scripted
provider. Recheck the evolution service, runner and HTTP asset map with UI changes.

Layer 10 · See [evolution](../evolution/README.md) for isolated attempts, version-bound authority and concealed judgments.
