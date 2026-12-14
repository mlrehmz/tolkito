<p align="center">
  <img src="docs/logo.svg" alt="" width="84" height="84">
</p>
<h1 align="center">Tolkito</h1>
<p align="center"><strong>A local writing studio for short-form video.</strong></p>
<p align="center">
  <a href="LICENSE"><img alt="License: source available" src="https://img.shields.io/badge/license-source_available-684996?style=flat-square"></a>
  <img alt="Status: development preview" src="https://img.shields.io/badge/status-development_preview-586475?style=flat-square">
  <img alt="Node.js 22" src="https://img.shields.io/badge/Node.js-22-357242?style=flat-square">
  <img alt="TypeScript: strict" src="https://img.shields.io/badge/TypeScript-strict-3268a8?style=flat-square">
  <img alt="Storage: SQLite" src="https://img.shields.io/badge/storage-SQLite-225579?style=flat-square">
</p>
<p align="center">
  <a href="docs/GETTING_STARTED.md">Getting started</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="#the-writing-room">Writing room</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#verification">Verification</a>
</p>

Tolkito helps you turn a rough idea into a script you can record. Work with five AI collaborators in a shared conversation, compare their suggestions against your brief, and decide which lines belong in the final cut. The conversation and script revisions stay in a local SQLite profile.

[![The Midnight Bus session showing the Writer’s opening, the Critic’s feedback and a follow-up for the Editor](docs/images/workspace.png)](docs/images/workspace.png)

*The Midnight Bus, a [scripted example](tests/04/readme.cjs) captured in Chromium. The Writer drafts a scene, the Critic challenges the reveal, and the creator prepares a follow-up for the Editor.*

## License

Tolkito is **source-available**. You can use it for free to learn and contribute. **Production use requires a separate paid license**, including internal workflows, client projects and scripts for publication. This applies even when you run Tolkito locally or provide a service free of charge.

Read the [Learning and Contribution License](LICENSE). The repository owner can license only rights they control. If a version includes outside contributions, production use also requires written paid permission from each applicable rights holder. See the [contribution policy](CONTRIBUTING.md).

## Quick start

From the repository root on Linux with Node.js 22.23.4 and npm 10.9.9, run the following commands.

```sh
npm ci --ignore-scripts
npx --no-install playwright-core install chromium
npm run build
npm run desktop
```

A dedicated Chromium window opens with a local profile. You can save a note immediately. To get replies, [configure a local model, Groq or Cloudflare Workers AI](docs/GETTING_STARTED.md#choose-a-model) and select the model in the message composer.

**Hosted inference sends prompts and included context to the selected provider.** Requests run automatically when you send a message or start an accepted workflow. Check billing and provider limits before enabling it.

## The writing room

| When you want to… | Try this |
| --- | --- |
| Start a separate project | Choose **New session** in the desktop sidebar. Select its title to rename it. |
| Keep an agent’s draft | Open a response under **Files** to preview or download its Markdown source. |
| Explore a premise | Ask the **Interviewer** to surface missing constraints. Use **Brief & plan** to define the audience and intent. |
| Compare approaches | Ask the **Director** for a plan. Invite the **Writer** to draft and the **Critic** to challenge claims or pacing. |
| Give feedback | Reply to a specific contribution. Edit and resend your own message while keeping the original exchange. |
| Revise a script | Ask the **Editor** to review a saved version. Compare changes, restore a revision, and export approved spoken text. |
| Check the evidence | Open **Inspect generation** to see the model, behavior version, sources and reported usage for a turn. |
| Evaluate a behavior change | Compare a candidate against a baseline using a local model, judge paired outputs blind, then decide whether to promote, activate or roll back the change. |

The current script editor targets Shorts with a hook, body and ending. Tolkito exports text. It does not render or publish video.

## Architecture

Read the [architecture guide](docs/ARCHITECTURE.md) for the request lifecycle, session isolation, provider accounting and recovery behavior.

```mermaid
flowchart LR
  UI[Browser workspace] -->|Authenticated commands| App[Local service]
  App -->|Validate and commit| DB[(SQLite)]
  DB -->|Queued work| Runner[Turn scheduler]
  Runner -->|Role and permitted context| Model[Local model or hosted API]
  Model -->|Streamed output| Runner
  Runner -->|Commit batches| DB
  DB -->|Events after cursor| App
  App -->|Committed updates| UI
```

- **Durability.** The browser follows committed events. A reconnect can replay missed text without issuing another generation request. [Storage](src/store/README.md) · [Execution](src/execution/README.md)
- **Attribution.** Each turn records its role and behavior version. Context compilation selects permitted revisions and records omissions. [Agents](src/agents/README.md) · [Context](src/context/README.md)
- **Creative control.** Planning gates, script approval and behavior activation are separate decisions. [Direction](src/direction/README.md) · [Scripts](src/scripts/README.md) · [Experiments](src/evolution/README.md)
- **Boundaries.** The browser talks to the loopback service. The service owns provider credentials and dispatch. [Transport](src/app/README.md) · [Inference](src/inference/README.md) · [Workspace](src/web/README.md)

## Verification

Close any running studio before rebuilding. The browser suite replaces `dist/`.

| Command | What it checks |
| --- | --- |
| `npm run check` | Strict TypeScript, formatting and lint rules |
| `npm test` | Automated service, storage and domain tests |
| `npm run test:layer -- 01 01.3` | Focused interruption and recovery scenarios |
| `npm run test:ui` | Chromium journeys with controlled providers |
| `npm run privacy` | Indexed file patterns and the npm package allowlist |

The [test guide](tests/README.md) covers selection and fixtures. The [labs](labs/README.md) document experiments and their limits. Scripted tests establish behavior under controlled conditions. Writing quality and the usefulness of a proposed behavior change require human review.

## Development status

Tolkito is a development preview distributed as source. Keep profiles, credentials, generated work and diagnostic logs outside Git. See the [setup and recovery guide](docs/GETTING_STARTED.md#troubleshooting) before retrying an interrupted request.
