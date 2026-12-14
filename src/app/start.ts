import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type InferenceVendor, openInference } from "../inference/runtime.ts";
import { openDesktop } from "./desktop.ts";
import { ownerEnvironment } from "./environment.ts";
import { listen } from "./http.ts";
import { openApp } from "./index.ts";
import { sessions } from "./sessions.ts";

const desktop = process.env.TOLKITO_DESKTOP === "1";
// Manual access codes stay confined to an interactive owner terminal.
if (!desktop && (!process.stdout.isTTY || !process.stdin.isTTY))
  throw new Error("Start the room from a private interactive terminal");
const [directory, endpoint, model, ...extra] = process.argv.slice(2);
if (!!endpoint !== !!model || extra.length)
  throw new Error("Usage: npm start -- [private-directory] [loopback-url model]");
const dir = resolve(
  directory ??
    process.env.TOLKITO_PROFILE ??
    join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "tolkito", "profile"),
);
await mkdir(dir, { recursive: true, mode: 0o700 });
const localEndpoint =
  endpoint && endpoint !== "groq" && endpoint !== "cloudflare"
    ? endpoint
    : process.env.TOLKITO_LOCAL_ENDPOINT;
const localModel = localEndpoint === endpoint ? model : process.env.TOLKITO_LOCAL_MODEL;
const initial =
  endpoint && model
    ? {
        provider: (endpoint === "groq" || endpoint === "cloudflare"
          ? endpoint
          : "local") as InferenceVendor,
        model,
      }
    : undefined;
const env = await ownerEnvironment(process.env);
const root = dir;
const windows = new Map<string, () => Promise<void>>();
const manage = sessions(root, async (id) => {
  const focus = windows.get(id);
  if (focus) return focus();
  await new Promise<void>((resolve, reject) => {
    windows.set(id, async () => {});
    void launch(id)
      .then(() => reject(Error("Closed")), reject)
      .finally(() => windows.delete(id));
    function started(focus: () => Promise<void>) {
      windows.set(id, focus);
      resolve();
    }
    async function launch(key: string) {
      await run(key, started);
    }
  });
});
await run("home", (focus) => windows.set("home", focus));
windows.delete("home");
async function run(id: string, ready: (focus: () => Promise<void>) => void) {
  const dir = id === "home" ? root : join(root, "session-" + id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const app = await openApp(dir, undefined, undefined, (readOnly) =>
    openInference(dir, {
      env,
      readOnly,
      ...(localEndpoint && localModel
        ? { local: { endpoint: localEndpoint, model: localModel } }
        : {}),
      ...(initial ? { initial } : {}),
    }),
  );
  try {
    const caps = await app.execute({ op: "capabilities" });
    const service = await listen(
      app,
      desktop && caps.kind === "capabilities" && !caps.readOnly
        ? (input) => manage(id, input)
        : undefined,
    );
    const shutdown = new AbortController();
    const finish = () => shutdown.abort();
    const stop = new Promise<void>((done) => {
      shutdown.signal.addEventListener("abort", () => done(), { once: true });
      process.once("SIGINT", finish);
      process.once("SIGTERM", finish);
    });
    try {
      const selection = await app.inference?.({ action: "status" });
      if (!selection) throw Error("Writer settings unavailable");
      process.stdout.write(
        `Open ${service.origin} · ${selection.active.provider === "manual" ? "Manual notes" : selection.active.model}\nProfile: ${dir}\nLLM requests are automatic within the configured allowance. Press Ctrl+C to close.\n`,
      );
      if (desktop) await openDesktop(service, shutdown.signal, ready);
      else {
        process.stdout.write(`One-time access code: ${service.bootstrap}\n`);
        await stop;
      }
    } finally {
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      await service.close();
    }
  } finally {
    await app.close();
  }
}
