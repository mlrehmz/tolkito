# web

## Responsibility

Render the conversation workspace, a collapsible team rail, contextual task drawers and optional script editor. Keep execution decisions in the service.

## Interface

Creator sends commands and follows scoped snapshots and SSE. Show offline state and reload invalid cursors.

## Dependencies

Browser APIs, studio wire types, the shared agent directory, and the bundled Marked lexer.

## State and privacy

Layout preferences persist through the local service. Unsent drafts remain in memory and trigger a reload warning. Keep access proofs in memory and render inert text.

## Verification

04.5, keyboard interruption during streaming. `npm run test:layer -- 04` and `npm run test:ui`. Run `npm run check` and `npm test`.

## Change impact

Recheck app, studio, store replay, execution, browser and tests/04 together when feed or lifecycle contracts change.

The controller in room.ts maps user actions to studio commands and reduces committed FeedEvent values to text and controls in cursor order. stream.ts accepts scope, applied cursor, volatile proof, abort signal and callbacks. It has no DOM dependency. layout.ts takes the workspace and typed element resolver and returns a layout refresh function. Its v2 panel and typography settings persist through the layout command. Legacy v1 preferences remain readable. Restyle the HTML and CSS without changing the wire format. Keep element IDs or adapt the resolver. Scripted responses exist only in the browser harness.

Choose Redirect to replace a turn's instruction with the text in the composer. Stopping preserves committed text. After a transport loss check the previous request before resolving uncertainty. Resume starts a new attempt. A held queue and an individually paused turn are independent.

Layer 05 · [Agent invitations](../agents/README.md) select scoped sessions and pinned behavior. Addressing never grants access. Recheck attributed history and inspector evidence with [05](../../tests/05/README.md).

conversations.ts owns one in-memory draft, reply target, search and scroll position per role view. inspector.ts renders per-attempt evidence from committed events. The timeline and authorization boundary remain unchanged when switching views. Missing timing or usage on older events is shown as unavailable.

## Studio direction · 06

Render the current brief and pending decision with inline controls. Recheck with `npm run test:layer -- 06` and `npm test`.

`direction.ts` projects the committed brief, plan, mode, spend and pending decision. Its collapsible controls retain an unsent brief while new room events arrive. A pending decision appears in the conversation as a review alert. Opening it reveals Preview, Accept, Reject and Discuss in the brief drawer. Brief refinements keep the original generation limit. Manual plan JSON, the Shorts template, bounded invitations, material issues and manual decisions use the same command envelope as conversation actions. Server validation remains authoritative; offline, read-only and in-flight states disable mutations. `node tests/06/ui.cjs` exercises the built local service with a scripted provider.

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

## Workspace boundaries

`workspace.ts` owns team addressing, onboarding and contextual drawer navigation. `mentions.ts` owns token recognition and keyboard suggestions. `models.ts` reads provider capabilities and makes explicit selection/catalog actions. `transfers.ts` reviews one pending external request through the authenticated local inference endpoint. None of these navigation actions dispatches inference by itself.

The default composer asks an agent. With no model, Send retains the message and opens configuration. Saving a note is an explicit message option. Agents are addressed independently or included in an accepted finite plan. The sidebar describes roles and does not imply every message triggers all five.

`room.css` provides shared controls, `tokens.css` defines the neutral palette and type defaults, `workspace.css` owns workspace/composer geometry, and `panels.css` owns contextual task forms. The script appears on request, and its section editor requires an agreed direction or an existing saved draft. The current script storage format remains a Short with hook/body/ending. Section saves retain other unsaved sections and approval stays blocked until the editor is clean.

Desktop and terminal sessions dispatch automatically after Send or an accepted workflow. The authenticated browser review dialog is available only to callers that explicitly install a review broker. Provider quotas still apply.

## Reply presentation and revisions

The build bundles the room and standalone mentions entry points with esbuild. The Markdown lexer runs locally. The renderer in `reply.ts` constructs allowlisted DOM nodes and leaves HTML, links and images inert. Only new feed batches enter the word display queue. Storage, cancellation and feed cursor advancement remain independent of presentation. History and reduced-motion views bypass word pacing.

`message-actions.ts` copies the source Markdown per attempt. Editing a creator message sends a separate revision to the original recipients. Editing a note posts a new local note. Neither path rewrites the event log or consumes a separate unsent composer draft.

## Creative timelines

`timelines.ts` lists and switches scoped branches, forks at a committed cursor, and
presents section comparisons for explicit creator approval. The service verifies
both heads and authorization at merge time. Unsaved message, brief, script and
fork drafts prompt before switching. A fork receipt belongs to the child and does
not advance the parent room head.
