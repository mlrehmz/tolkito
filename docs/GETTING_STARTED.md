# Getting started with Tolkito

[Overview](../README.md) · [Choose a model](#choose-a-model) · [First script](#write-your-first-script) · [Troubleshooting](#troubleshooting)

This guide covers free use for learning and contributing. Before using Tolkito in production, obtain a separate paid license. See the [license terms](../LICENSE).

## Install and open the studio

Use Linux with a graphical session, Node.js 22.23.4 and npm 10.9.9. These are the tested versions. The application uses the SQLite library bundled with Node.js. The standalone SQLite command is optional.

Run these commands in the checkout.

```sh
node --version
npm --version
npm ci --ignore-scripts
npx --no-install playwright-core install chromium
npm run build
npm run desktop
```

The desktop command launches a dedicated, authenticated Chromium window. Install full Chromium for desktop use. A headless shell alone only covers automated browser tests.

**Try it without a model.** In the composer, open the message options, choose **Save a note**, enter a sentence and send it. Reload the page. The sentence should still be there. Saving a note never asks an agent to reply.

### Organize desktop sessions

Choose **New session** in the sidebar, give it a title and choose **Create**. Each session opens in its own window with a separate room and history. Select a name under **Sessions** to open or focus that room. Select the current title to rename it.

Under **Files**, select an agent reply to preview it and choose **Download .md** for the Markdown source. These previews come from the conversation. Downloading a reply does not approve it as a script.

### Use your own browser

Session management is available in desktop mode. After building, run `npm start` in a private interactive terminal instead of the desktop command. Open the loopback address it prints and enter the one-use access code in that browser. Keep the terminal open. Press Ctrl+C to shut down the service. The address can change on each launch.

## Choose a model

Stop the application before changing its startup environment. Run the next command in the same shell where you configured the model or credentials. A previously saved model selection takes precedence over a startup suggestion.

### Local model

Start a compatible streaming chat completions server separately. The server must provide token usage. Tolkito does not install model weights.

```sh
export TOLKITO_LOCAL_ENDPOINT=http://127.0.0.1:8080
export TOLKITO_LOCAL_MODEL=your-served-model-id
npm run desktop
```

Substitute the actual port and model ID. The adapter adds `/v1/chat/completions` to a root URL. Use a numeric loopback address. Select the local provider and model in the composer, then choose **Use selection**.

### Groq or Cloudflare Workers AI

The hosted adapters require the following settings in the owner process.

| Provider | Required environment variables |
| --- | --- |
| Groq | `GROQ_API_KEY` |
| Cloudflare Workers AI | `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` |

Set only the credentials you need through a private environment or secret manager. The desktop launcher also checks the Linux keyring via `secret-tool` using attributes `application=tolkito` and `credential=<variable name>`. Explicit environment values take precedence. Keep credentials out of shell history, Git and the composer.

Check that billing is disabled on the provider account before enabling hosted requests.

```sh
TOLKITO_FREE_ONLY=1 TOLKITO_REQUEST_LIMIT=5 npm run desktop
```

1. Open the model control inside the composer and select the provider.
2. Choose **Refresh catalog** to query the account for models. This makes a network request. A catalog entry alone does not establish streaming compatibility.
3. Select an available chat model and choose **Use selection**. Confirm the composer shows the expected provider and model.
4. Send a short, non-sensitive prompt. Check **Inspect generation** for the model and reported usage.

**Dispatch is automatic.** A hosted request can include the brief, quoted replies, script text and permitted references. `TOLKITO_FREE_ONLY=1` enables the hosted path after your account check. It cannot enforce provider billing. The request limit defaults to five and accepts values from 1 to 1,000. The local ledger persists across restarts. Several agent turns can consume several requests. Provider quotas are separate.

## Write your first script

1. Choose **Ask team** in message options. Type `@Writer Give me a one-sentence opening for a silent mystery on a bus.` Press Enter to send. Shift+Enter adds a line.
2. Watch the reply appear. Use **Copy** to retain its Markdown. Use **Edit** on your message to send a revision to the same recipients. The original remains visible.
3. Open **Brief & plan**, specify the intended effect, audience and constraints, then review the generation budget. Agree on a direction before drafting in the script editor.
4. Open the script panel. Write and save a section, compare revisions, then approve a clean saved version. Export the approved spoken text.

A role filter shows part of the shared conversation. It does not create a private channel. Use **Reply** to quote a particular output. Use **Run separately** to omit the quoted work from an independent proposal.

## Profiles and privacy

By default, the profile lives in `$XDG_DATA_HOME/tolkito/profile`, falling back to `$HOME/.local/share/tolkito/profile`. To try an isolated profile, run the following command.

```sh
TOLKITO_PROFILE="$HOME/.local/share/tolkito/practice" npm run desktop
```

Use a private directory outside the repository. Keep unsent drafts safe before closing or reloading. They live in memory. Read the [storage guide](../src/store/README.md) before attempting backup or restoration.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| An access code is requested | Use the dedicated desktop window, or the fresh code from the terminal that started this browser service. A consumed code cannot be reused. |
| A message produces no reply | Check whether you saved a note. Choose conversation mode and confirm the active model and queue state. |
| A provider is unavailable | Check the required variables, the hosted opt-in and the account ID. Restart after changing the environment. Refresh the catalog and inspect the model details. |
| A reply stops midway | Committed text remains visible. Verify the previous request ended before resuming. A new attempt can consume another request. |
| Usage is uncertain | Check the provider’s usage record. Open **Model details & usage** and reconcile the confirmed total. Never guess the token count. |
| A profile is read-only | Close the other owner of the profile. Reopen it once the first service has stopped. |
| Changes are missing after a source update | Save drafts and close the studio. Run `npm ci --ignore-scripts`, `npm run build` and then `npm run desktop`. |

For reproducible checks without hosted credentials, see [Verification](../README.md#verification).
