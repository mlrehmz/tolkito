# 04

## Responsibility

Layer 04. Exercise streaming, interruption and recovery through the real application. No live inference.

## Interface

Run commands, reconnect the feed and compare browser and headless history. Fail on stale publication.

## Dependencies

Node runner, disposable loopback fixtures and browser harness.

## State and privacy

Use synthetic turns and clean temporary profiles. No test endpoint in release.

## Verification

04.1–04.5, F1 and restart races. `npm run test:layer -- 04` and `npm run test:ui`. Run `npm run check` and `npm test`.

## Change impact

Recheck app, studio, store replay, execution, browser and tests/04 together when feed or lifecycle contracts change.

Run the browser suite after installing matching Chromium as described in the [root guide](../../README.md). The harness starts a separate scripted server, blocks non-loopback browser requests and uses private temporary profiles. The local endpoint emits an invented bus ending. Stop closes the connection but leaves termination uncertain. The suite writes timing samples outside the checkout.

The crash preload runs only in a disposable child. It intercepts the selected SQLite commit before or after durable publication. Kill only that child. The fixture initializes an empty profile first so transaction numbers refer to send, claim, batch and finish in that order. The expected replay contains exactly the committed prefix plus a recovery hold for any unfinished attempt. Run `npm run test:layer -- 04 04.2` after any change to transaction boundaries.
