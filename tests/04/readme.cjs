// Opt-in documentation capture. No owner profile, hosted provider or live credential.
const { chromium } = require("playwright-core");
const { mkdtemp, rm } = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const replies = [
  "**00:00 – 00:04**  ·  A coin rolls down the aisle of an empty night bus.\n\n**00:04 – 00:08**  ·  It stops against a red shoe. The seat above it is empty.\n\n**00:08 – 00:12**  ·  Cut to the driver’s mirror. A child waves from the back row.",
  "The shoe already tells us someone was here. Save the wave for the last shot.\n\nWhat if the driver **waves first**? Now we want to know who he can see.",
];
(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const { enterRoom } = await import("../../dist/app/desktop.js");
  const { sessions } = await import("../../dist/app/sessions.js");
  const dir = await mkdtemp(join(tmpdir(), "tolkito-capture-"));
  const app = await openApp(dir, undefined, {
    model: "scripted",
    async *stream() {
      yield { type: "delta", sequence: 1, text: replies.shift() };
      yield { type: "done", tokens: 100 };
    },
  });
  const manage = sessions(dir, async () => {});
  await manage("home", { action: "rename", title: "The Midnight Bus" });
  await manage("home", { action: "create", title: "A letter from Mars" });
  await manage("home", { action: "create", title: "The quiet hour" });
  const service = await listen(app, (input) => manage("home", input));
  const browser = await chromium.launch();
  try {
    const c = await browser.newContext({
      viewport: { width: 1366, height: 840 },
      deviceScaleFactor: 2,
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    await c.route("**/*", (route) =>
      new URL(route.request().url()).origin === service.origin ? route.continue() : route.abort(),
    );
    await enterRoom(c, service);
    const page = await c.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(service.origin);
    await page.fill(
      "#direction",
      "@Writer @Critic Give me a silent opening on an empty bus. Then challenge the reveal.",
    );
    await page.click("#send");
    await page.waitForSelector("#files button[data-writing=false]");
    await page.waitForFunction(
      () => document.querySelectorAll("#files button[data-writing=false]").length === 2,
    );
    await page.fill("#direction", "@Editor Keep the coin. Let’s try the driver’s point of view.");
    await page.mouse.move(1, 1);
    await page.screenshot({
      path: process.env.README_CAPTURE || "docs/images/workspace.png",
      animations: "disabled",
    });
  } finally {
    await browser.close();
    await service.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
