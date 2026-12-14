# inference

## Responsibility

Translate bounded agent inputs to local llama.cpp-compatible chat, Groq or Cloudflare. Scheduling,
slot ownership, publication and durable attempt state belong to execution.

## Local adapter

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

## Hosted adapters and accounting

[cloud.ts](cloud.ts) shares the streaming adapter for Groq and Cloudflare. The owner configures `GROQ_API_KEY` or both `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Hosted selection requires `TOLKITO_FREE_ONLY=1`. Verify billing settings at the provider first. This flag records operator intent and cannot check the account’s plan or guarantee a zero charge.

[runtime.ts](runtime.ts) stores provider selection and request accounting in the profile's `inference.sqlite`. `TOLKITO_REQUEST_LIMIT` defaults to 5 and accepts 1 through 1000. A request is recorded before transport starts. A pending request with unknown usage blocks further dispatch until the owner confirms usage. The counter is local to this profile and does not reset when the external provider resets its quotas.

[hosted.ts](hosted.ts) contains a separate in-memory accounting fixture that uses synthetic cost units. The production allowance uses the persistent runtime ledger.

## State and privacy

No persisted credentials, prompts or raw response diagnostics. Only safe fixed
errors escape the transport. The room worker owns durable generation records. The inference runtime owns model selection and usage reconciliation. Importing this module never runs a model.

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

## Selection and dispatch

`runtime.ts` owns profile-local provider/model selection, explicit account-catalog reads and a durable request allowance. It initializes only after the application acquires its profile lease. Recovery views read available settings without writing. Settings and ledger paths reject public or symlink storage. Environment credentials remain in owner memory and are never stored in these databases.

Groq and Cloudflare share the transport adapter. Catalog listing and successful visible generation are distinct evidence. Changing an active model never retries or falls back automatically. Catalog mutations serialize, and switching while work is active is rejected. Unknown usage remains held until the owner reconciles it.

Production startup dispatches automatically within configured allowances. An injected approval callback can opt into one-use review for custom integrations. A typed pretransport refusal settles as not dispatched, while a transport error retains unknown termination.

[environment.ts](../app/environment.ts) optionally reads named Tolkito credentials from the operating-system keyring; explicit environment values take precedence. Desktop browser processes receive a narrow environment allowlist excluding provider keys. No provider calls occur at startup or while reading local status.

The model settings view reports confirmed total tokens summed from this profile's
hosted request records. The count includes prompt and output tokens supplied by
the provider or manually reconciled for an interrupted request. Unknown requests
remain separate. The sum is not account-wide quota, cost, or local-model usage.
The context inspector's conservative budget is measured in UTF-8 bytes, not a
model tokenizer's count.
