const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const dir = await mkdtemp(join(tmpdir(), "tolkito-workspace-"));
  const app = await openApp(dir);
  const service = await listen(app);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    let failed = false;
    await page.route("**/api", (route) => {
      if (!failed && route.request().postDataJSON().op === "capabilities") {
        failed = true;
        return route.abort();
      }
      return route.fallback();
    });
    await page.goto(service.origin);
    assert(await page.locator("#workspace").isHidden());
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.querySelector("#send").disabled);
    assert(failed);
    assert(await page.locator("#access").isHidden());
    assert(await page.locator("#tabs").isHidden());
    assert(
      await page.locator("#workspace").evaluate((el) => el.style.gridTemplateColumns.length > 0),
    );
    assert.match(await page.locator("#notice").textContent(), /notes only/i);
    assert.match(await page.locator("#outputState").textContent(), /No turn yet/);
    assert.doesNotMatch(await page.locator("#output").textContent(), /Reloading/);
    const resize = page.locator("#projectSplit");
    await resize.press("ArrowUp");
    const height = (await page.locator("#project").boundingBox()).height;
    assert(height >= 96);
    await resize.press("ArrowDown");
    assert((await page.locator("#project").boundingBox()).height > height);
    await page.locator("#scriptBody").fill("Unsent draft");
    await page.locator("#scriptBody").evaluate((el) => el.setSelectionRange(2, 7));
    await page.locator("#draftMove").click();
    assert.ok(
      await page.evaluate(
        () =>
          document.querySelector("#draft").offsetLeft < document.querySelector("#room").offsetLeft,
      ),
    );
    await page.locator("#draftFocus").click();
    assert.equal(await page.locator("#room").isHidden(), true);
    await page.locator("#draftFocus").click();
    assert.equal(await page.locator("#room").isVisible(), true);
    await page.locator("#draftClose").click();
    assert.equal(await page.locator("#draft").isHidden(), true);
    assert.equal(await page.locator("#roomClose").isDisabled(), true);
    await page.locator("#layout").click();
    await page.locator("#draftView").check();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#scriptBody").inputValue(), "Unsent draft");
    assert.deepEqual(
      await page.locator("#scriptBody").evaluate((el) => [el.selectionStart, el.selectionEnd]),
      [2, 7],
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#roomTab").focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("#draftTab").getAttribute("aria-selected"), "true");
    assert.equal(await page.locator("#roomTab").getAttribute("tabindex"), "-1");
    assert.deepEqual(
      await page.evaluate(() => [localStorage.length, sessionStorage.length]),
      [0, 0],
    );
    const preferences = await page.evaluate(async () => {
      const { bindLayout } = await import("/layout.js");
      const initial = JSON.stringify({
        version: 1,
        project: false,
        room: true,
        draft: true,
        order: "draft",
        selected: "draft",
        fraction: 0.5,
        projectHeight: 120,
        theme: "dark",
        face: "system-ui",
        size: 110,
        alpha: 90,
      });
      const writes = [];
      bindLayout(
        document.querySelector("#workspace"),
        (id) => document.getElementById(id),
        initial,
        (value) => writes.push(value),
      );
      const loaded =
        document.documentElement.dataset.theme === "dark" &&
        !document.querySelector("#projectView").checked;
      const noWriteOnLoad = writes.length === 0;
      document.querySelector("#roomView").click();
      return { loaded, noWriteOnLoad, writes, local: localStorage.length };
    });
    assert.equal(preferences.loaded, true);
    assert.equal(preferences.noWriteOnLoad, true);
    assert.equal(preferences.writes.length, 1);
    assert.ok(Buffer.byteLength(preferences.writes[0]) <= 512);
    assert.equal(JSON.parse(preferences.writes[0]).room, false);
    assert.equal(preferences.local, 0);
    console.log("workspace interactions passed");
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
