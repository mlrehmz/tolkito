import { resolve } from "node:path";
import { localProvider } from "../inference/index.ts";
import { listen } from "./http.ts";
import { openApp } from "./index.ts";

// Display the single-use code only on an interactive owner terminal.
if (!process.stdout.isTTY) throw new Error("Start the room from a private interactive terminal");
const [directory, endpoint, model, ...extra] = process.argv.slice(2);
if (!directory || !!endpoint !== !!model || extra.length)
  throw new Error("Usage: npm start -- <private-directory> [loopback-url model]");
const provider = endpoint && model ? localProvider(endpoint, model) : undefined;
const app = await openApp(resolve(directory), undefined, provider);
try {
  const service = await listen(app);
  try {
    process.stdout.write(
      `Open ${service.origin} · ${provider ? "Local Writer" : "Manual notes"}\nOne-time access code: ${service.bootstrap}\nPress Ctrl+C to close.\n`,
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
