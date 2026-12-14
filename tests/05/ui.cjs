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
      input = page.getByRole("textbox", { name: "Message", exact: true });
    assert.equal(await page.locator("#roomFocus").isVisible(), false);
    await page.getByLabel("Conversation panel options", { exact: true }).click();
    assert.equal(await page.locator("#roomFocus").isVisible(), true);
    await page.getByLabel("Conversation panel options", { exact: true }).click();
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
    await page.context().grantPermissions(["clipboard-write", "clipboard-read"]);
    const mine = page.locator("article.creator").first();
    const theirs = page.locator("article[data-task]").first();
    await mine.getByRole("button", { name: "Copy", exact: true }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Check the premise");
    await theirs.getByRole("button", { name: "Copy", exact: true }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "A concrete opening.");
    await input.fill("Keep this draft");
    await mine.getByRole("button", { name: "Edit", exact: true }).click();
    const edit = page.getByLabel("Edit message", { exact: true });
    assert.equal(await edit.inputValue(), "Check the premise");
    await edit.fill("@Editor check the hook");
    await page.getByRole("button", { name: "Send revision" }).click();
    assert.match(await page.locator(".message-editor [role=status]").innerText(), /recipients/);
    assert.equal(calls.length, 3);
    await edit.fill("Check the hook instead");
    await page.getByRole("button", { name: "Send revision" }).click();
    await page.waitForFunction(
      () => document.querySelectorAll("article[data-task] details").length === 4,
    );
    assert.equal(calls[3], "Check the hook instead");
    assert.equal(
      await page.locator("article.creator").last().getAttribute("data-revision-of"),
      await mine.getAttribute("data-event"),
    );
    assert.equal(await input.inputValue(), "Keep this draft");
    assert.equal(await mine.locator(".speech").innerText(), "Check the premise");
    assert.equal(await page.locator("article[data-task] b").last().innerText(), "Critic");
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
