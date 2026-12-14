# How Tolkito works

Tolkito is a single-owner writing room. The browser displays work, the local service decides which actions are valid, and a SQLite worker records what happened. A model can propose a change. The creator decides what enters the script.

## From message to reply

```mermaid
sequenceDiagram
    participant UI as Workspace
    participant App as Local service
    participant DB as Room worker
    participant Run as Scheduler
    participant AI as Selected provider
    UI->>App: Send with room scope, command ID and expected cursor
    App->>DB: Validate and enqueue
    DB-->>App: Committed receipt
    App-->>UI: Receipt
    App->>Run: Wake
    Run->>DB: Claim a turn and record its inputs
    Run->>AI: System brief and authorized context
    loop Streaming
        AI-->>Run: Text deltas
        Run->>DB: Commit ordered batches
        DB-->>App: Committed events
        App-->>UI: Scoped event stream
    end
    Run->>DB: Record outcome
```

A receipt acknowledges the command. The browser advances its reading cursor only when it applies an event. After a lost response, retrying the same command ID with the same payload recovers the receipt. Changing the payload under that ID causes a conflict. This protects local writes. It cannot guarantee exactly-once execution on a remote model server.

The [scheduler](../src/execution/index.ts) serializes generation within a room. [Word pacing](../src/web/reply.ts) runs after batches commit. Reloading replays the stored Markdown without replaying the typing animation. Stopping preserves committed text. If transport loss leaves provider termination uncertain, the owner must resolve that uncertainty before retrying.

## What each boundary owns

| Boundary | Responsibility |
| --- | --- |
| [Workspace](../src/web/README.md) | Conversation views, drafts, panels, keyboard input, Markdown rendering and revision controls |
| [Application](../src/app/README.md) and [policy](../src/policy/README.md) | Loopback transport, session checks and composition of the active provider with the room |
| [Studio](../src/studio/contracts.ts) and [store](../src/store/README.md) | Typed commands, scope validation, ordered events, command receipts and recovery |
| [Agents](../src/agents/README.md) and [direction](../src/direction/README.md) | Role selection, pinned behavior, finite plans, invitations and creator decisions |
| [Context](../src/context/README.md) | Authorized evidence, provenance, corrections and input limits |
| [Inference](../src/inference/README.md) | Model selection, request accounting and streaming adapters |
| [Scripts](../src/scripts/README.md) | Section changes, proposal attribution, revision checks and approved export |
| [Evolution](../src/evolution/README.md) | Isolated comparisons, blind judgments, promotion and recovery |

## Sessions and storage

A desktop session opens a profile with its own room history, layout, model selection and request ledger. The [session directory](../src/app/sessions.ts) records titles and IDs in `sessions.json`. The first session uses the root profile. Additional sessions use generated subdirectories. Titles are local metadata and never become filesystem paths.

Switching the conversation filter to Writer or Critic changes which messages are visible **inside the same session**. It creates no new permission boundary. Agent identities are scoped to the project and timeline. Each role can identify its teammates. Explicit reply links identify the author of quoted text, and independent proposals exclude the prior reply.

The worker holds a profile lease and writes `room.sqlite` using SQLite WAL and full synchronization. A second owner cannot take over a live profile. The [backup and recovery rules](../src/store/README.md#backup-restore-and-deletion) apply to the room database. A recovery image depends on the original source remaining available. Keep separate backups of other profile files if needed. Drafts in the composer live in memory until sent.

## What leaves the machine

With a configured local endpoint, the adapter sends requests to loopback. Selecting Groq or Cloudflare allows the selected service to receive the role brief and authorized turn context. That context can include quoted replies, script text and eligible references. Provider credentials stay in the service process. The desktop launcher passes a limited environment to Chromium.

[Provider selection and accounting](../src/inference/runtime.ts) persist in `inference.sqlite`. A catalog result only indicates model availability. Verification requires visible output with accounted usage. Requests dispatch automatically for an accepted action, with no silent retry or provider substitution. An interrupted request with unknown usage blocks subsequent dispatch until reconciled. The request cap applies per profile. Provider account quotas and billing apply across sessions.

## Script and behavior changes

A conversation reply and a saved script revision have different lifecycles. The script editor checks the revision base before accepting a proposal. Restoration creates a new revision, and export requires approval of the selected revision.

Behavior experiments run paired inputs against a frozen baseline and candidate using a local provider. Blind review records the creator’s judgments before revealing assignments. Promotion and activation are separate actions. A favorable comparison is evidence about those cases only. It does not establish general writing quality or autonomous improvement.

## Verification

Run `npm run check` and `npm test` for static checks and the cumulative suite. Run `npm run test:ui` with Chromium installed to exercise the built app against controlled providers. This command rebuilds `dist`, so close any running workspace that serves assets from that directory first. Use [the browser tests](../tests/04/ui.cjs) to trace streaming, interruption and replay assertions.
