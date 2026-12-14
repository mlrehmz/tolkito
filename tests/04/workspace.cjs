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
    assert.equal(await page.locator("#draftView").isChecked(), false);
    assert.equal(await page.locator("#roomView").isChecked(), true);
    assert.equal(await page.locator("#projectView").isChecked(), true);
    assert.equal(await page.locator("#draft").isHidden(), true);
    assert(
      await page.locator("#workspace").evaluate((el) => el.style.gridTemplateColumns.length > 0),
    );
    assert.match(await page.locator("#notice").textContent(), /choose a provider and model/i);
    assert.match(await page.locator("#outputState").textContent(), /No turn yet/);
    assert.doesNotMatch(await page.locator("#output").textContent(), /Reloading/);
    const resize = page.locator("#projectSplit");
    const originalWidth = (await page.locator("#project").boundingBox()).width;
    const layoutSaved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api") &&
        response.request().method() === "POST" &&
        response.request().postDataJSON().op === "layout",
    );
    await resize.press("ArrowRight");
    const wider = (await page.locator("#project").boundingBox()).width;
    assert(wider > originalWidth);
    assert.equal((await layoutSaved).status(), 200);
    const savedLayout = await app.execute({ op: "capabilities" });
    assert.equal(savedLayout.kind, "capabilities");
    assert.equal(JSON.parse(savedLayout.settings).version, 2);
    assert.equal(JSON.parse(savedLayout.settings).projectWidth, wider);
    await page.reload();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.waitForFunction(
      (width) =>
        Math.abs(document.querySelector("#project").getBoundingClientRect().width - width) < 1,
      wider,
    );
    const projectSave = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api") &&
        response.request().method() === "POST" &&
        response.request().postDataJSON().op === "layout",
    );
    await resize.press("ArrowLeft");
    assert((await page.locator("#project").boundingBox()).width < wider);
    assert.equal((await projectSave).status(), 200);
    await page.locator("#directionToggle").click();
    const drawer = page.locator("#directionBody"),
      drawerGrip = drawer.locator("[data-resize-context]");
    await drawerGrip.waitFor({ state: "visible" });
    const initialDrawerWidth = (await drawer.boundingBox()).width;
    const drawerSave = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api") &&
        response.request().method() === "POST" &&
        response.request().postDataJSON().op === "layout",
    );
    await drawerGrip.press("ArrowLeft");
    const keyboardDrawerWidth = (await drawer.boundingBox()).width;
    assert.equal(keyboardDrawerWidth, initialDrawerWidth + 16);
    assert.equal((await drawerSave).status(), 200);
    const drawerSettings = await app.execute({ op: "capabilities" });
    assert.equal(JSON.parse(drawerSettings.settings).contextWidth, keyboardDrawerWidth);
    await page.reload();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.locator("#directionToggle").click();
    await page.waitForFunction(
      (width) =>
        Math.abs(document.querySelector("#directionBody").getBoundingClientRect().width - width) <
        1,
      keyboardDrawerWidth,
    );
    const pointerGrip = page.locator("#directionBody [data-resize-context]"),
      gripBox = await pointerGrip.boundingBox(),
      pointerStartWidth = (await page.locator("#directionBody").boundingBox()).width;
    assert(gripBox);
    const pointerSave = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api") &&
        response.request().method() === "POST" &&
        response.request().postDataJSON().op === "layout",
    );
    await page.mouse.move(gripBox.x + 3, gripBox.y + gripBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(gripBox.x - 21, gripBox.y + gripBox.height / 2);
    await page.mouse.up();
    const pointerDrawerWidth = (await page.locator("#directionBody").boundingBox()).width;
    assert(pointerDrawerWidth >= pointerStartWidth + 20);
    assert.equal((await pointerSave).status(), 200);
    const pointerSettings = await app.execute({ op: "capabilities" });
    assert.equal(JSON.parse(pointerSettings.settings).contextWidth, pointerDrawerWidth);
    await page.reload();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.locator("#directionToggle").click();
    await page.waitForFunction(
      (width) =>
        Math.abs(document.querySelector("#directionBody").getBoundingClientRect().width - width) <
        1,
      pointerDrawerWidth,
    );
    await page.locator("#briefIntent").fill("Exercise layout preservation");
    await page.locator("#briefForm button[type=submit]").click();
    await page.locator("#pendingDecision").waitFor({ state: "visible" });
    await page.locator("#planToggle").click();
    await page.locator("#resolutionText").fill("Proceed with the test draft.");
    await page.locator("#finishDirection").click();
    await page.waitForFunction(() =>
      document.querySelector("#scriptDecision").textContent.startsWith("Direction agreed"),
    );
    await page.locator("#directionToggle").click();
    await page.locator("#toggleDraft").click();
    assert.equal(await page.locator("#draft").isVisible(), true);
    await page.locator("#scriptBody").fill("Unsent draft");
    await page.locator("#scriptBody").evaluate((el) => el.setSelectionRange(2, 7));
    const scriptMenu = page.locator("#draft .panel-menu");
    await scriptMenu.locator("summary").click({ timeout: 5000 });
    await page.locator("#draftMove").click({ timeout: 5000 });
    assert.ok(
      await page.evaluate(
        () =>
          document.querySelector("#draft").offsetLeft < document.querySelector("#room").offsetLeft,
      ),
    );
    await page.locator("#draftFocus").click({ timeout: 5000 });
    assert.equal(await page.locator("#room").isHidden(), true);
    await page.locator("#draftFocus").click({ timeout: 5000 });
    assert.equal(await page.locator("#room").isVisible(), true);
    await scriptMenu.locator("summary").click({ timeout: 5000 });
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
    try {
      await page.waitForFunction(
        () => {
          const rail = document.querySelector("#project");
          return rail.hidden && getComputedStyle(rail).display === "none";
        },
        null,
        { timeout: 5000 },
      );
    } catch (error) {
      const railState = await page.locator("#project").evaluate((rail) => ({
        hidden: rail.hidden,
        display: getComputedStyle(rail).display,
        viewport: innerWidth,
        drawerOpen: rail.closest("#workspace").classList.contains("teamDrawerOpen"),
      }));
      throw new Error(`Team rail did not hide at mobile width: ${JSON.stringify(railState)}`, {
        cause: error,
      });
    }
    assert.equal(await page.locator("#project").isHidden(), true);
    await page.locator("#toggleProject").click();
    assert.equal(await page.locator("#project").isVisible(), true);
    assert.equal(
      await page.locator("#workspace").evaluate((el) => el.classList.contains("teamDrawerOpen")),
      true,
    );
    await page.locator("#toggleProject").click();
    assert.equal(await page.locator("#project").isHidden(), true);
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
    assert.equal(JSON.parse(preferences.writes[0]).version, 2);
    assert.equal(JSON.parse(preferences.writes[0]).projectWidth, 208);
    assert.equal(JSON.parse(preferences.writes[0]).contextWidth, 470);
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
