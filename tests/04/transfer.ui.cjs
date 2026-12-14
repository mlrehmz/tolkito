const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");
(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const { openInference } = await import("../../dist/inference/runtime.js");
  const { browserApproval } = await import("../../dist/app/approval.js");
  const dir = await mkdtemp(join(tmpdir(), "tolkito-review-"));
  const broker = browserApproval();
  let calls = 0;
  const runtime = openInference(dir, {
    env: { GROQ_API_KEY: "placeholder-only", TOLKITO_FREE_ONLY: "1" },
    initial: { provider: "groq", model: "openai/gpt-oss-20b" },
    approve: broker.approve,
    review: broker,
    fetch: async () => {
      calls++;
      return new Response(
        "data: " +
          JSON.stringify({
            choices: [{ delta: { content: "A visible approved story." }, finish_reason: null }],
          }) +
          "\n\ndata: " +
          JSON.stringify({
            choices: [{ delta: {}, finish_reason: "stop" }],
            usage: { total_tokens: 50 },
          }) +
          "\n\ndata: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const app = await openApp(dir, undefined, undefined, runtime),
    service = await listen(app),
    browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    page.setDefaultTimeout(8000);
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.locator("#connectForm button").click();
    await page.waitForSelector("#send:enabled");
    await page.fill("#direction", "Write a synthetic story about a kite.");
    await page.click("#send");
    await page.locator("#transferDialog").waitFor();
    assert.equal(calls, 0);
    assert.match(await page.innerText("#transferDestination"), /groq.*gpt-oss-20b/);
    assert.match(await page.textContent("#transferPreview"), /synthetic story/);
    assert.doesNotMatch(await page.textContent("#transferDialog"), /placeholder-only/);
    await page.click("#declineTransfer");
    await page.locator("#transferDialog").waitFor({ state: "hidden" });
    assert.equal(calls, 0);
    await page.waitForSelector("#send:enabled");
    await page.fill("#direction", "Try another synthetic story.");
    await page.click("#send");
    await page.locator("#transferDialog").waitFor();
    await page.keyboard.press("Escape");
    assert(await page.locator("#transferAlert").isVisible());
    assert.equal(calls, 0);
    await page.click("#reviewTransfer");
    await page.click("#approveTransfer");
    await page.locator("#feed .speech").filter({ hasText: "A visible approved story." }).waitFor();
    assert.equal(calls, 1);
    await page.locator("#transferDialog").waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".turn-state")].some((n) => n.textContent === "Saved"),
    );
    await page.fill("#direction", "Cancel before approval.");
    await page.click("#send");
    await page.locator("#transferDialog").waitFor();
    await page.click("#closeTransfer");
    await page.click("#stop");
    await page.locator("#transferAlert").waitFor({ state: "hidden" });
    assert.equal(calls, 1);
    console.log(
      "In-app transfer review passed: exact preview, decline, dismiss/reopen, approve once and stop before dispatch",
    );
  } finally {
    broker.close();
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
