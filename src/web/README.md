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
