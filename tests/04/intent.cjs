const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");
(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { openInference } = await import("../../dist/inference/runtime.js");
  const { listen } = await import("../../dist/app/http.js");
  const dir = await mkdtemp(join(tmpdir(), "tolkito-intent-"));
  let calls = 0;
  const runtime = openInference(dir, {
    env: { GROQ_API_KEY: "placeholder", TOLKITO_FREE_ONLY: "1" },
    approve: async () => false,
    fetch: async () => {
      calls++;
      return calls === 1
        ? new Response(null, { status: 429 })
        : Response.json({ data: [{ id: "writer-one" }, { id: "whisper-large-v3" }] });
    },
  });
  const app = await openApp(dir, undefined, undefined, runtime),
    service = await listen(app),
    browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    page.setDefaultTimeout(6000);
    await page.goto(service.origin);
    assert(await page.locator("#workspace").isHidden());
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.locator("#connectForm button").click();
    await page.waitForSelector("#send:enabled");
    assert(await page.locator("#access").isHidden());
    assert(await page.locator("#draft").isHidden());
    assert.equal(await page.locator("#agents button").count(), 5);
    assert.equal(await page.inputValue("#mode"), "send");
    assert(await page.locator("#independent").isHidden());
    await page.fill("#direction", "Keep this idea");
    await page.click("#send");
    await page.locator("#models").waitFor();
    assert.equal(await page.inputValue("#direction"), "Keep this idea");
    await page.selectOption("#vendor", "cloudflare");
    assert(await page.isDisabled("#applyModel"));
    assert.match(await page.innerText("#modelNotice"), /CLOUDFLARE/);
    await page.selectOption("#vendor", "groq");
    assert.match(await page.locator("#modelCost").textContent(), /Confirmed total: 0 tokens/);
    assert.match(await page.locator("#modelCost").textContent(), /account-wide usage and costs/);
    assert.equal(calls, 0);
    await page.route("**/inference", (route) => route.fulfill({ status: 503 }), { times: 1 });
    await page.click("#refreshModels");
    await page.waitForSelector("#refreshModels:enabled");
    assert.match(await page.innerText("#modelNotice"), /Unable to confirm/);
    await page.click("#refreshModels");
    await page
      .getByText(/rate limit/i)
      .first()
      .waitFor();
    await page.click("#refreshModels");
    await page.waitForFunction(() => document.querySelector("#model").value === "writer-one");
    await page.selectOption("#model", "whisper-large-v3");
    assert(await page.isDisabled("#applyModel"));
    await page.selectOption("#model", "writer-one");
    await page.click("#applyModel");
    await page.locator("#models").waitFor({ state: "hidden" });
    assert.equal(runtime.view().active.model, "writer-one");
    await page.click("#chooseModel");
    await page.selectOption("#vendor", "manual");
    await page.click("#applyModel");
    await page.locator("#models").waitFor({ state: "hidden" });
    assert.equal(await page.inputValue("#mode"), "send");
    assert.equal(await page.inputValue("#direction"), "Keep this idea");
    assert.equal(calls, 2);
    assert.equal(
      await page.evaluate(() =>
        window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
      ),
      false,
    );
    await page.click("#meetTeam");
    assert.equal(await page.locator("#agentDescriptions section").count(), 5);
    await page.keyboard.press("Escape");
    await page.fill("#direction", "A shared draft worth retaining");
    await page.selectOption("#conversation", "Writer");
    await page.fill("#direction", "Carry this Writer idea");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "Ask Critic", exact: true }).click();
    assert.equal(await page.inputValue("#conversation"), "Writer");
    assert.equal(await page.inputValue("#direction"), "Carry this Writer idea");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Ask Critic", exact: true }).click();
    assert.equal(await page.inputValue("#conversation"), "");
    assert.equal(await page.inputValue("#direction"), "Carry this Writer idea @Critic ");
    await page.selectOption("#conversation", "Writer");
    assert.equal(await page.inputValue("#direction"), "Carry this Writer idea");
    await page.selectOption("#conversation", "");
    await page.fill("#direction", "Contact user@Critic for review");
    await page.getByRole("button", { name: "Ask Critic", exact: true }).click();
    assert.equal(await page.inputValue("#direction"), "Contact user@Critic for review @Critic ");
    await page.fill("#direction", '"@Critic?"');
    assert.equal(await page.innerText("#recipientLabel"), "To Critic");
    await page.fill("#direction", "");
    await page.locator(".panel-menu summary").first().click();
    await page.evaluate(() => {
      window.stopClicks = 0;
      const button = document.querySelector("#stop");
      button.disabled = false;
      button.addEventListener(
        "click",
        (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
          window.stopClicks++;
        },
        true,
      );
    });
    await page.locator(".panel-menu summary").first().press("Escape");
    assert.equal(await page.evaluate(() => window.stopClicks), 0);
    assert.equal(await page.locator(".panel-menu").first().getAttribute("open"), null);
    await page.evaluate(() => {
      document.querySelector("#stop").disabled = true;
    });
    await page.locator(".panel-menu summary").first().click();
    await page.locator("#roomFocus").click();
    assert.equal(await page.locator("#roomFocus").getAttribute("aria-pressed"), "true");
    await page.click("#startBrief");
    assert(await page.locator("#briefIntent").isVisible());
    await page.locator('[data-close-context="directionBody"]').click();
    assert.equal(await page.locator("#roomFocus").getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator(".panel-menu").first().getAttribute("open"), null);
    await page.locator(".panel-menu summary").first().click();
    await page.locator("#roomFocus").click();
    await page.locator(".panel-menu summary").first().click();
    await page.setViewportSize({ width: 390, height: 768 });
    await page.click("#startBrief");
    assert(await page.locator("#briefIntent").isVisible());
    await page.locator('[data-close-context="directionBody"]').click();
    assert(await page.locator("#project").isHidden());
    assert.equal(await page.evaluate(() => document.activeElement.id), "startBrief");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.fill("#direction", "Keep this idea");
    await page.click("#directionToggle");
    assert(await page.locator("#briefIntent").isVisible());
    await page.locator('[data-close-context="directionBody"]').click();
    assert.equal(await page.inputValue("#direction"), "Keep this idea");
    await page.click("#memoryToggle");
    assert(await page.locator("#memoryText").isVisible());
    await page.locator('[data-close-context="memoryBody"]').click();
    await page.locator("#messageOptions summary").click();
    await page.selectOption("#mode", "post");
    await page.locator("#messageOptions summary").click();
    await page.fill("#direction", "Save this thought");
    await page.click("#send");
    await page.getByText("Save this thought", { exact: true }).waitFor();
    assert.equal(calls, 2);
    await page.reload();
    await page.getByText("Save this thought", { exact: true }).waitFor();
    assert.equal(await page.inputValue("#mode"), "send");
    await page
      .locator("article.creator")
      .first()
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await page.getByLabel("Edit message", { exact: true }).fill("Revised local thought");
    await page.getByRole("button", { name: "Save revision" }).click();
    await page.getByText("Revised local thought", { exact: true }).waitFor();
    assert.equal(calls, 2);
    await page.reload();
    await page.getByText("Revised local thought", { exact: true }).waitFor();
    await page.getByText("Save this thought", { exact: true }).waitFor();
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const input = await page.locator("#direction").boundingBox();
      assert(
        input && input.x >= 0 && input.x + input.width <= width && input.y + input.height < 768,
      );
    }
    console.log(
      "Intent journeys passed: model setup, explicit note, team, contextual tools, reload and laptop/mobile geometry",
    );
  } finally {
    await browser.close();
    await service.close();
    await app.close();
    runtime.close();
    await rm(dir, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
