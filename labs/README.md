# Validation labs

## Responsibility

Compare candidate approaches before choosing production dependencies. Start with [durability](durability/README.md) for E3 (01.1–01.5).

## Interface

Scenario drivers accept scripted operations and report committed observations, refusals and failures to [tests](../tests/README.md).

## Dependencies

Only lab-local candidates and Node tooling. Keep product entry points independent of experiments.

## State and privacy

Use disposable files. Keep raw runs and machine details local.

## Verification

Run `npm run test:layer -- 01` including lost acknowledgments, then `npm run check` and `npm test`.

## Change impact

Revisit affected fixtures, comparison decisions and future application contract tests.
Layer 02 compares [retrieval](retrieval/README.md) and [workspace designs](ux/README.md) using synthetic data.
The optional [provider probe](providers/README.md) uses only synthetic retrieval evidence.
