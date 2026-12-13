# Discovery checks

## Responsibility

02.1–02.4 query behavior and manual design evaluation. No production readiness claims.

## Interface

Compare required evidence with query results. Inspect the three workspace variants with the same task sheet. Human observations stay separate.

## Dependencies

Node test runner, F2 and lab entry points. No model or external services.

## State and privacy

Synthetic data only. Reset by reopening the study. Keep raw observations private.

## Verification

Run `npm run test:layer -- 02` for scope leaks, then `npm run check` and `npm test`. Manual E5 includes failure recovery and keyboard navigation.

## Change impact

Recheck E4, E5 and future browser flows.
Provider tests inject HTTP responses and never use real credentials.
