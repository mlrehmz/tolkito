# E3 recovery laboratory

## Responsibility

Layer 01 compares three ways to dispatch authorized work under the same faults.
The [interruption fixture](../../tests/fixtures/interruption/README.md) fixes
the input. This lab has no application schema, browser or model connection.

## Interface

[Scenario tests](../../tests/01/README.md) call `scenario(t)`. Each
`run(...steps)` starts a new process against the same disposable profile and
returns the ordered snapshots requested by `read`. The parent's `requests`
records each call across all runs. See [the operation types](contract.ts).

| Operation              | Observation                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `submit`               | The task name is the synthetic submission ID. Repeating it is inert. Only one attempt runs at a time.                                  |
| `batch`, `complete`    | Publish an ordered batch or finish once. Faults suspend immediately before or after commit.                                            |
| `steer`, `stop`        | Revoke an active Writer and record the correction together, or pause or cancel queued work. A terminal signal frees the stopping slot. |
| `recover`, `authorize` | Release eligible inherited queue entries, or explicitly restart a selected interrupted attempt.                                        |
| `acceptDuplicateRisk`  | Allow one new attempt for an uncertain request. Preserve the original uncertainty.                                                     |
| `idle`                 | Advance the deterministic scheduler until the next request waits for scripted input or nothing is ready.                               |
| `read`                 | Observe task states and committed text after a batch cursor, up to 64 batches. Invalid windows fail.                                   |
| `unavailable`, `crash` | Make SQLite reject writes, or stop at a parent-controlled termination barrier.                                                         |

## Dependencies

Node's built-in SQLite and test runner suffice for the small core. Only the
[optional project](comparison/README.md) installs framework dependencies.
The child selects `core` by default. Unknown names fail before dispatch.

## State and privacy

The child owns the database. It commits intent before calling the adapter.
A lost acknowledgment leaves the attempt uncertain. A known local request
interrupted by process loss requires fresh authorization. An interrupted
task cannot publish old text. A failed write blocks new work in that session.
The driver exposes only a temporary home and the selected adapter to the child.

## Verification

Run `npm run test:layer -- 01`, `npm run check` and `npm test` at the root.
For example, `npm run test:layer -- 01 01.4` probes ambiguous acceptance and
duplicate retry decisions. A process kill cannot simulate physical power loss.

## Change impact

Recheck the driver, all engines and the F1 expectations. Port the applicable
cases to the future service and streaming interfaces. A lab result cannot
certify browser delivery or production storage.
