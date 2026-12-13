# Tolkito

Tolkito is a local writing studio in development for creators of short videos.
The creator directs a conversation between an Interviewer, Director, Writer,
Critic and Editor. The goal is to let the creator interrupt a draft, compare
suggestions and trace a line back to the decision behind it.

## Current scope

The local service saves creator messages in SQLite and serves authenticated
requests on loopback. The Living Room follows committed turns and supports interruption.
A local model shared by five roles is optional. Hosted generation is unavailable.

Consider a Writer who has just said “The bus stopped.” The creator changes the
ending and the old request emits another sentence. The first sentence should
still be there tomorrow. The second must never enter the draft. Opening the
room must never restart a request.

## Run the lab

Use Linux with Node 22.23.4, npm 10.9.9 and a writable local temporary
directory. The lab checks the **SQLite bundled with Node** for FTS5, WAL,
FULL synchronization, foreign keys and SQLite 3.51.3 or newer. The standalone
SQLite CLI is independent. Node warns that its SQLite API is experimental.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:layer -- 01 01.3
```

The last command runs only interruption and recovery controls. The tests need
no credentials, model, GPU or network after dependency installation. A missing
test selection fails. For a cached installation add `--offline` to `npm ci`.

## How the experiment works

```mermaid
flowchart LR
    Driver[Scenario driver] -->|commands and faults| Child[Disposable process]
    Child <-->|intent and committed output| DB[(SQLite)]
    Child -->|authorized attempt| Engine[Dispatch adapter]
    Engine --> Provider[Scripted provider]
    Provider -->|request observed| Driver
    Child -->|snapshot and cursor| Driver
```

Only the parent can end its test child at a crash barrier. It retains the
request count across restarts. Each case owns a new temporary directory.
The results cover process loss and simulated storage refusal. They say
nothing about power failures, real billing, creative quality or UI latency.

## Development

- [Labs](labs/README.md) describes the experimental boundary. See the
  [recovery contract](labs/durability/README.md) and
  [optional comparison](labs/durability/comparison/README.md).
- [Tests](tests/README.md) documents case selection and [fixtures](tests/fixtures/README.md).
- Run `npm run check` for strict TypeScript, formatting and lint checks.
  Run `npm run privacy` to inspect the Git index and check package contents.
  Pattern matching is a backstop. Review the complete diff before sharing it.

Keep real profiles, credentials and run logs out of Git. This package is
private and its package allowlist contains only this overview and the manifest.

## Workspace and retrieval studies

Open the [workspace comparison](labs/ux/index.html) in a browser to try three
scripted designs for the same short film. Switching designs resets the trial.
See the [review sheet](labs/ux/README.md) for the tasks.

Run `npm run test:layer -- 02` for the [retrieval study](labs/retrieval/README.md).
Living Room opens by default. Synthetic relevance labels remain provisional.

## Local room service

Run `npm run build` to compile the [service](src/README.md) into a clean
`dist/`. Run `npm run test:layer -- 03` to exercise disposable profiles.
The trusted host opens the profile and optionally starts the HTTP transport.
Use a dedicated private directory outside the checkout.

```js
import { openApp } from "./dist/app/index.js";
import { listen } from "./dist/app/http.js";

const app = await openApp(profileDirectory);
try {
  const local = await listen(app);
  try {
    const room = await app.execute({ op: "open" });
    // Pass the room and transport to the trusted host. Never log credentials.
  } finally {
    await local.close();
  }
} finally {
  await app.close();
}
```

See the [transport](src/app/README.md), [command shapes](src/studio/README.md)
and [backup and restore restrictions](src/store/README.md).

## Open the Living Room

Use a private terminal and a new directory outside this checkout.

```sh
npm run build
npm start -- "$HOME/.tolkito-room"
```

Open the printed local address and enter the one-use code in that browser. Keep the terminal private. Ctrl+C closes the service. This starts in manual mode. To enable local generation, append your existing llama.cpp loopback URL and model name as two arguments. The [adapter](src/inference/README.md) requires streamed usage. No model is installed or downloaded.

Enter sends a message. Shift+Enter adds a line. Escape requests a stop. Partial text remains visible and a lost connection leaves the outcome uncertain. Check that the previous request ended before confirming a fresh attempt. Adjust panels, typography and contrast from Reading & layout.

Run `npm run test:layer -- 04` and `npm run test:ui`. The latter requires matching Chromium, available via `npx --no-install playwright-core install chromium --only-shell` before offline testing. The scripted endpoint is confined to tests. See [browser](src/web/README.md) and [execution](src/execution/README.md).

## Address a participant

Select Writer, Critic, Director, Interviewer or Editor in the conversation picker for a direct assignment. In the shared room, try `@Writer @Critic propose two approaches`. With no mention the Writer answers. Each selected participant gets one turn in the same queue. A reply quotes the selected output. Check Independent to omit that output from the next prompt. Search, reading position and unsent text stay with each view until reload.

Open **Inspect generation** under an answer for its trigger, model, pinned behavior version, inputs, timing and reported tokens. An unavailable value means the service lacks evidence. Role views filter one shared history. They are not private channels.

Run `npm run test:layer -- 05` for routing and identity tests. The [agent contracts](src/agents/README.md) describe the version boundary.

## Direct a Short

Open **Studio direction**. Supply a brief or skip the interview, check the generation limit and accept the brief. You can also ask the Director for a plan and authorize up to three planning attempts. Review the proposed plan before work begins. Writer and Critic work independently. Preview both takes, raise a material issue if needed, then approve the next stage. Collaborative mode pauses again for the final rationale. Supervised mode asks at every stage. Autonomous mode can complete an approved plan without further creative votes.

Use **Plan & manual controls** to revise the template, invite a contribution or record your own decision. A changed brief invalidates prior work. The studio limit counts attempted plan work and invitations for this room, including interrupted attempts. Direct assignments also consume that limit once a brief exists. A stopped stage needs a reviewed replan. Recovery holds still require human action. Suggestions stay in the conversation.

See [direction](src/direction/README.md) and run `npm run test:layer -- 06` and `npm run test:ui`.
