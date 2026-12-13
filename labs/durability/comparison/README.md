# Optional dispatch engines

## Responsibility

Layer 01.5 repeats the [same recovery contract](../README.md) with two
alternative native dispatch paths. This directory is a separate npm project.
Removing its installation leaves the default lab intact.

## Interface

Each module exports `open(path, provider)`, returning `dispatch` and `close`.
Opening a session must never send a request. The child calls the engine only
after committing an authorized intent. The native task or graph node invokes
the provider callback. Further output comes from the same external script in
every test. The parent counts callbacks across crashes.

## Dependencies

| Candidate                                         | Native behavior used                                                              | Additional code and risk                                                                                                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node 22.23.4 (MIT), SQLite 3.54.1 (public domain) | Atomic changes, WAL recovery and uniqueness constraints                           | The application owns scheduling, holds, revocation and replay. Port the tests before replacing the disposable schema.                                            |
| Pi Durable 1.10.0 (MIT)                           | Custom task admission, scheduling, abandonment on restart and terminal receipts   | A second SQLite database plus a single-use in-process permit. Native receipts cannot atomically update the application store. Recheck restart policy on upgrade. |
| LangGraph JS 1.8.0 (MIT)                          | A StateGraph node and synchronous MemorySaver checkpoints, one thread per attempt | A custom file snapshot rewrites retained history with each checkpoint. Changes to serialization or saver layout require revalidation. Replay must stay explicit. |

## State and privacy

The shared SQLite store remains authoritative for permissions, receipts,
text, corrections and retry decisions. Native state lives under the same
test-owned temporary directory. No live model or provider credentials are used.
A lost acknowledgment cannot establish whether a real provider charged a request.

## Verification

Run from the repository root after the normal install.

```sh
npm ci --prefix labs/durability/comparison --ignore-scripts
npm run check:comparison
TOLKITO_ENGINE=pi npm run test:layer -- 01
TOLKITO_ENGINE=graph npm run test:layer -- 01
npm run test:layer -- 01
npm run check
npm test
```

Some upstream declarations conflict with exact optional property types.
The first comparison type check includes all declarations under strict mode.
A second pass enables exact optional properties for the owned code while
skipping checks internal to third-party declarations. The root check retains
both strict and exact optional properties.

## Change impact

Recheck the [same cases](../../../tests/01/recovery.test.ts) and the engine
decision after any change to dependency versions, request ownership, or the
point at which a request is considered acknowledged.

## Decision

Carry forward the small TypeScript core with SQLite. Each column below is a
run of the same [scripted scenarios](../../../tests/01/recovery.test.ts)
with a separate temporary profile per case.

| Scenario                                                  | Core  | Pi    | Graph |
| --------------------------------------------------------- | ----- | ----- | ----- |
| 01.1 Restart, reads and correction                        | 3/3   | 3/3   | 3/3   |
| 01.2 Commit boundaries, replay, ordering and failures     | 10/10 | 10/10 | 10/10 |
| 01.3 Steering, dependencies and recovery controls         | 8/8   | 8/8   | 8/8   |
| 01.4 Lost acknowledgment and authorized retry             | 2/2   | 2/2   | 2/2   |
| 01.5 Slow reader, repeated submission and storage refusal | 3/3   | 3/3   | 3/3   |

All three paths still need the same six application safeguards in this
experiment. They cover submission identity, intent before dispatch, selective
recovery, revocation, ordered replay and conditional completion. The core has
one database and zero third-party runtime packages. Each framework adds a
second persistent history without removing any of those responsibilities.

This comparison covers dispatch through the adapters above. It cannot establish
the safety of a framework's default model loop. Reconsider the choice if an
alternative can replace application responsibilities while keeping one
authoritative transaction boundary. Repeat these tests against the eventual
service before relying on its recovery behavior.
