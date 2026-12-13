const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

// Scripted local providers exercise the built HTTP application without a model.
(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const directory = await mkdtemp(join(tmpdir(), "tolkito-agents-ui-"));
  const calls = [];
  const app = await openApp(directory, undefined, {
    model: "scripted-local",
    async *stream({ text }) {
      calls.push(text);
      yield { type: "delta", text: "A concrete opening.", sequence: 1 };
      yield { type: "done", tokens: 12 };
    },
  });
  const service = await listen(app);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(8000);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === service.origin ? route.continue() : route.abort(),
    );
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.getByRole("combobox", { name: "Conversation view" }).selectOption("Writer");
    const picker = page.locator("#conversation"),
      input = page.locator("#direction");
    await input.fill("Unsent draft");
    await page.locator("#find").fill("draft");
    await picker.selectOption("Critic");
    assert.equal(await input.inputValue(), "");
    await input.fill("Check the premise");
    await page.locator("#send").click();
    await page.locator(".turn-state").filter({ hasText: "Saved" }).waitFor();
    assert.equal(await page.locator("article[data-task] b").innerText(), "Critic");
    const timings = await page.evaluate(async () => {
      const details = document.querySelector("article[data-task] details");
      const samples = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        details.querySelector("summary").click();
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        samples.push(performance.now() - start);
        details.open = false;
      }
      details.open = true;
      return samples;
    });
    const info = await page.locator("article[data-task] details pre").innerText();
    for (const label of [
      "scripted-local",
      "Check the premise",
      "agent-critic",
      "Total tokens · 12",
      "assignment",
    ])
      assert(info.includes(label), info);
    await picker.selectOption("Writer");
    assert.equal(await input.inputValue(), "Unsent draft");
    assert.equal(await page.locator("#output").textContent(), "No turns in this conversation.");
    assert.equal(await page.locator("#find").inputValue(), "draft");
    await picker.selectOption("Critic");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    await input.fill("Why?");
    await page.locator("#send").click();
    await page.waitForFunction(
      () => document.querySelectorAll("article[data-task] details").length === 2,
    );
    assert.equal(calls.length, 2);
    assert.match(calls[1], /A concrete opening/);
    await page.waitForFunction(
      () => document.querySelectorAll(".turn-state")[1]?.textContent === "Saved",
    );
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    let requested;
    const intercepted = new Promise((resolve) => {
      requested = resolve;
    });
    await page.route("**/api", async (route) => {
      if (route.request().postDataJSON().op === "send") {
        const response = await route.fetch();
        requested();
        await hold;
        await route.fulfill({ response });
      } else await route.fallback();
    });
    await input.fill("Already sent");
    await page.locator("#send").click();
    await intercepted;
    await picker.selectOption("Writer");
    release();
    await page.waitForFunction(() => !document.querySelector("#send").disabled);
    assert.equal(await input.inputValue(), "Unsent draft");
    await picker.selectOption("Critic");
    assert.equal(await input.inputValue(), "", "Sent draft must be cleared in its original view");
    const p95 = [...timings].sort((a, b) => a - b)[18];
    console.log(JSON.stringify({ p95, timings }));
    assert(p95 < 150);
  } finally {
    await browser.close();
    await service.close();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
