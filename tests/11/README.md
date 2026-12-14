# tests/11

## Responsibility

Public contract and integration coverage for Layer 11 cases 11.1–11.5. Keep assertions at the application seam so branch visibility, persistence, attribution and approvals are exercised together.

## Interface

Use authorized application commands and reads, committed event feeds, search, session projections, inspector output and exported script text. Do not assert private SQL layout or implementation class structure.

## Dependencies

Use the existing Node test runner, disposable profiles, scripted provider and [synthetic F5 timelines](../fixtures/timelines/README.md). Browser checks use the existing local Chromium harness. No live provider or external service.

## State and privacy

Each case owns and removes its synthetic profile. Keep blind holdouts, creator data, credentials, raw logs and generated artifacts outside tracked fixtures. Current access restrictions must be asserted on historical branches and after restart.

## Verification

First red is 11.1: fork at a committed cursor before a later correction and verify the inherited prefix, brief, script, agent pins and approved preferences. Then cover nested cutoffs, every sibling and later-event read path, shared-budget scheduling, stale merge review, conflicts, duplicate acceptance, restart, restore, privacy deletion and exact export. `npm run test:layer -- 11` is pending until runnable cases exist; the final gate also runs `npm test`, `npm run check`, `npm run build`, `npm run test:ui` and `npm run privacy`.

## Change impact

Recheck [timelines](../../src/timelines/README.md), [scripts](../../src/scripts/README.md), [context](../../src/context/README.md), [policy](../../src/policy/README.md), [execution](../../src/execution/README.md), [store](../../src/store/README.md), [web](../../src/web/README.md), and [F5](../fixtures/timelines/README.md) when branch or merge semantics change.
