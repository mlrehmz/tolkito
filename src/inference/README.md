# inference

## Responsibility

Layer 04. Translate bounded Writer input to local llama.cpp chat. Scheduling,
slot ownership, publication and durable attempt state belong to execution.

## Interface

`localProvider(endpoint, model)` in `index.ts` constructs a `Provider` without
connecting. Its `stream({brief, text, attempt, signal})` yields nonempty text
with sequence numbers starting at 1, followed by one `{type:"done", tokens}`.
Tokens are the provider's final `usage.total_tokens`, including prompt tokens.
Only the current scoped brief and authorized turn are sent, as system and user
messages in that order. There is no history lookup.

A root endpoint becomes `/v1/chat/completions`; a non-root path is used as given.
Only HTTP with literal `127.0.0.1` or `[::1]` is accepted. Credentials, query
parameters, fragments, DNS names and redirects are refused. The request uses
`stream:true`, `stream_options:{include_usage:true}` and a fixed
`max_tokens:512`. Brief plus turn must fit 32,768 UTF-8 bytes; model names fit
256 bytes and attempt IDs fit 128 ASCII letters, digits, underscores or hyphens.
These are adapter safety bounds, not a claim that any selected model's context
window fits every request. Model selection and compatible context remain the
caller's responsibility.

The response must be `text/event-stream`. LF and CRLF event boundaries, comments
and fragmented UTF-8 text are supported. One choice is supported. Completion
requires a `stop` or `length` finish reason, valid nonnegative integer total
usage and `[DONE]`. Tool calls, malformed JSON, contradictory usage and text
after a finish reason are rejected. Events are limited to 65,536 bytes and the
whole incoming stream to 4,194,304 bytes.

Malformed data, HTTP failure, stream loss and cancellation throw the safe
`Provider outcome unknown` error. Already yielded text remains actual observed
partial output. The signal reaches the HTTP transport and is checked before
buffered events are yielded. Closing the transport never proves that the model
server stopped; execution must retain its conservative slot state. There are
no retries or provider fallbacks.

## Generic hosted accounting

No hosted vendor is selected and no hosted transport exists. `hostedLedger(cap)`
in `hosted.ts` is an offline, synchronous accounting seam using synthetic integer
cost units. Reservation requires explicit selection, disclosure and eligibility,
a finite nonnegative maximum and available cap. Local-only data is represented
as ineligible. Callers must derive these policy decisions from current exact
scope, selected data and authorization, and include every billable token class
in the maximum. This seam accepts no credentials or prompt content.

Reservations are atomic within one ledger instance and identical IDs are
idempotent for accounting only. A reservation receipt is never dispatch
permission or permission to retry. Unknown charges remain held; confirmed cost
releases the reservation and records spend once. Invalid or conflicting
settlements preserve existing accounting. Execution/policy owns durable
reservations before any future real dispatch. This in-memory fixture seam must
not authorize real spending or survive a restart by itself. Vendor integration,
credential handling, provider-specific billing classes and durable hosted
reconciliation remain outstanding for L12 after explicit provider selection.

## State and privacy

No persisted credentials, prompts or raw response diagnostics. Only safe fixed
errors escape the transport. Execution owns durable generation records, cost
reconciliation and model authorization. Importing this module never runs a model.

## Verification

`tests/04/adapter.test.ts` exercises 04.4 through controlled loopback endpoints:
serialization, split text and usage, bounded input, malformed/oversized streams,
loss, cancellation reaching transport, unknown outcomes, hosted refusal,
reservation races and terminal reconciliation. It makes no live inference calls.

Run `node --experimental-strip-types --test tests/04/adapter.test.ts` for this
file, or `npm run test:layer -- 04 04.4` for the case. Cumulative gates are
`npm run check`, `npm test`, `npm run build` and the L04 browser harness.

## Change impact

Provider output feeds execution and the browser harness. Changes to input limits,
sequence, usage or terminal conditions require their regression checks together
with adapter tests. Store replay must keep observed partial text and never treat
transport loss as known slot termination.

Layer 08 live compatibility · Keep reasoning markup and its contents out of spoken text, even across fragmented transport deltas. Verify the final usage frame independently of visible text. Models that support it should be started with thinking disabled in their chat template.
