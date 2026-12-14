import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { cloudTransport } from "../inference/cloud.ts";
import { localProvider } from "../inference/index.ts";
import { supervised } from "../inference/session.ts";
import { listen } from "./http.ts";
import { openApp } from "./index.ts";

// Display the single-use code only on an interactive owner terminal.
if (!process.stdout.isTTY) throw new Error("Start the room from a private interactive terminal");
const [directory, endpoint, model, ...extra] = process.argv.slice(2);
if (!directory || !!endpoint !== !!model || extra.length)
  throw new Error("Usage: npm start -- <private-directory> [loopback-url model]");
async function select(directory: string) {
  if (!endpoint || !model) return undefined;
  if (endpoint !== "groq" && endpoint !== "cloudflare") return localProvider(endpoint, model);
  if (!process.stdin.isTTY || process.env.TOLKITO_FREE_ONLY !== "1")
    throw Error("Verify a free account with billing disabled, then set TOLKITO_FREE_ONLY=1");
  const transport = cloudTransport(endpoint, process.env);
  if (model !== transport.model) throw Error(`Expected model ${transport.model}`);
  const limit = Number(process.env.TOLKITO_REQUEST_LIMIT ?? 1);
  const trial = supervised(
    resolve(directory),
    transport,
    async (preview, signal) => {
      const tty = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return (
          (await tty.question(
            `\nSend this request to ${endpoint}?\n${preview}\nType SEND to approve this request only. Any other answer declines. \n`,
            { signal },
          )) === "SEND"
        );
      } finally {
        tty.close();
      }
    },
    limit,
  );
  await mkdir(resolve(directory), { mode: 0o700 });
  return {
    ...trial,
    async *stream(input: Parameters<typeof trial.stream>[0]) {
      try {
        yield* trial.stream(input);
      } catch (error) {
        const message =
          error instanceof Error &&
          /^(No visible reply\. Check usage and shorten the prompt|Check provider quota before another trial|Verify credentials and account access|Check model and streaming support|Shorten the trial prompt|Transfer declined|Trial exhausted or a previous request has unknown usage)$/.test(
            error.message,
          )
            ? error.message
            : "Check provider usage before retrying";
        process.stdout.write(`\n${message}. No automatic retry.\n`);
        throw Error("Trial stopped");
      }
    },
  };
}
const provider = await select(directory);
const app = await openApp(resolve(directory), undefined, provider);
try {
  const service = await listen(app);
  try {
    process.stdout.write(
      `Open ${service.origin} · ${provider?.supervised ? `${provider.model} · approve each request here` : provider ? "Local Writer" : "Manual notes"}\nOne-time access code: ${service.bootstrap}\nPress Ctrl+C to close.\n`,
    );
    await new Promise<void>((done) => {
      process.once("SIGINT", () => done());
      process.once("SIGTERM", () => done());
    });
  } finally {
    await service.close();
  }
} finally {
  await app.close();
}
