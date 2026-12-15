# 05

## Responsibility

Layer 05. Verify addressed turns and attribution with isolated profiles and scripted loopback requests.

## Interface

Drive public commands, feeds and browser inspection. Fail on duplicate calls, cross-session input or misleading evidence.

## Dependencies

Studio wire types, local modules and Node built-ins. No hosted requests.

## State and privacy

The store owns pins and authorized history. Addressing cannot extend access. Independent turns omit prior proposals.

## Verification

05.1–05.4. `npm run test:layer -- 05`. Run `npm run test:ui`, `npm run check` and `npm test`.

## Change impact

Recheck execution, scoped policy, session isolation, replay and browser inspector when changing identities or pins.

The Writer cancellation fixture waits for abort and then acknowledges termination. The Critic must still run. The reply fixture checks the exact text seen by the adapter. The browser harness injects a deterministic adapter into the built app, rejects external browser traffic and measures 20 inspector expansions through two animation frames. The harness removes its own temporary profile on exit.

The collaboration repair will test typed peer requests at the application and hosted-adapter seams. Unsupported, malformed and unapproved tool requests must never dispatch a teammate.
