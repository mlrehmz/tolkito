# Optional Layer 02 inference probe

Node only. Input is a fixed synthetic F2 ending query scoped by retrieval. Output is provider, model, status and whether the answer matches the fixture. No room text, private data, secrets or raw replies in reports. Offline tests inject transport. No automatic runs.

Use only confirmed free accounts with available allowance. Supply GROQ_API_KEY and/or CLOUDFLARE_API_TOKEN with CLOUDFLARE_ACCOUNT_ID through the process environment. Run node --experimental-strip-types labs/providers/probe.ts with groq, cloudflare or auto. Auto prefers Groq and switches once on HTTP 429 or 5xx. Each endpoint gets at most one attempt per run. No billing or quota lookup. Models differ, so results are attributed separately.

The one-word probe caps Groq output at 128 tokens including reasoning and Workers AI at 8. A fallback can request at most 136 output tokens across both attempts, plus prompt tokens. No retries on timeouts, incomplete answers or authorization errors. These caps apply per invocation, not across runs.
