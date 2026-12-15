const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const dir = await mkdtemp(join(tmpdir(), "tolkito-timelines-ui-"));
  let app = await openApp(dir);
  let service = await listen(app);
  let serviceClosed = false,
    appClosed = false;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === service.origin ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const root = await app.execute({ op: "open" });
    assert.equal(root.kind, "room");
    const issue = async (timeline, request) => {
      const room = await app.execute(timeline ? { op: "open", timeline } : { op: "open" });
      assert.equal(room.kind, "room");
      const result = await app.execute({
        scope: room.scope,
        expected: room.cursor,
        id: randomUUID(),
        ...request,
      });
      assert.equal(result.kind, "receipt", JSON.stringify(result));
      return result;
    };
    const saved = await issue(undefined, { op: "post", text: "The first committed note" });
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.getByText("The first committed note", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Timeline: Main" }).click();
    const menu = page.getByRole("region", { name: "Creative timelines" });
    assert.equal(
      await menu.getByText("Main", { exact: true }).getAttribute("aria-current"),
      "true",
    );
    await menu.getByRole("button", { name: "Fork timeline" }).click();
    assert.equal(await menu.getByLabel("Committed cursor").inputValue(), String(saved.cursor));
    assert.equal(await menu.getByLabel("Committed cursor").getAttribute("min"), "0");
    await menu.getByLabel("Timeline name").fill("Alternative");
    await menu.getByRole("button", { name: "Create timeline" }).click();
    await menu.getByText("Timeline created.").waitFor();
    await menu.getByRole("button", { name: "Close timelines" }).click();
    await page.getByLabel("Message options").click();
    await page.locator("#mode").selectOption("post");
    await page.locator("#direction").fill("Parent after fork");
    await page.getByRole("button", { name: "Save note", exact: true }).click();
    await page.getByText("Parent after fork", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Timeline: Main" }).click();
    await menu.getByRole("button", { name: "Compare Alternative" }).click();
    await menu
      .getByText("Comparison unavailable. Both timelines need a script and access.")
      .waitFor();
    await menu.getByRole("button", { name: "Alternative", exact: true }).click();
    await page.getByRole("button", { name: "Timeline: Alternative" }).waitFor();
    await page.getByText("The first committed note", { exact: true }).waitFor();
    const trigger = page.getByRole("button", { name: "Timeline: Alternative" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    await menu.getByRole("button", { name: "Fork timeline" }).click();
    const earliest = Number(await menu.getByLabel("Committed cursor").getAttribute("min"));
    assert.ok(earliest > 0);
    await menu.getByLabel("Committed cursor").fill(String(earliest - 1));
    assert.equal(
      await menu.getByLabel("Committed cursor").evaluate((input) => input.validity.rangeUnderflow),
      true,
    );
    await menu.getByLabel("Committed cursor").fill(String(earliest));
    assert.match(
      await menu.locator("#forkCursorHelp").textContent(),
      new RegExp(`Earliest supported event: ${earliest}\\.`),
    );
    await menu.getByLabel("Timeline name").fill("بديل Nested");
    await menu.getByLabel("Timeline name").press("Enter");
    await menu.getByText("Timeline created.").waitFor();
    await menu.getByRole("button", { name: "بديل Nested", exact: true }).waitFor();
    assert.equal(await menu.locator("#forkTimeline").isVisible(), false);
    await page.screenshot({ path: "/tmp/tolkito-timelines-11.png" });
    await menu.getByRole("button", { name: "Close timelines" }).click();
    await page.locator("#direction").fill("Unsaved branch draft");
    await page.getByRole("button", { name: "Timeline: Alternative" }).click();
    page.once("dialog", (dialog) => dialog.dismiss());
    await menu.getByRole("button", { name: "Main", exact: true }).click();
    assert.equal(await page.locator("#direction").inputValue(), "Unsaved branch draft");
    page.once("dialog", (dialog) => dialog.accept());
    await menu.getByRole("button", { name: "Main", exact: true }).click();
    await page.getByRole("button", { name: "Timeline: Main" }).waitFor();
    assert.equal(await page.locator("#direction").inputValue(), "");
    const afterFork = await issue(undefined, {
      op: "post",
      text: "Parent still accepts a command",
    });
    assert.ok(afterFork.cursor > saved.cursor);
    await issue(undefined, {
      op: "direct",
      action: {
        kind: "brief",
        limit: 8,
        brief: {
          format: "30 second Short",
          intent: "A quiet mystery",
          audience: "Curious viewers",
          constraints: "One room",
        },
      },
    });
    const resolved = await issue(undefined, {
      op: "direct",
      action: { kind: "resolve", text: "Use a quiet reveal" },
    });
    await issue(undefined, {
      op: "script",
      action: {
        kind: "create",
        decision: resolved.event,
        lines: {
          hook: "A visitor arrives.",
          body: "A blue light appears.",
          ending: "The door closes.",
        },
        reason: "Approved direction",
      },
    });
    const opened = await app.execute({ op: "open" });
    const fork = await issue(undefined, {
      op: "fork",
      cutoff: opened.cursor,
      name: "Merge source",
    });
    await issue(fork.event, {
      op: "script",
      action: {
        kind: "edit",
        base: 1,
        section: "ending",
        text: "The light follows them.",
        reason: "Try another close",
      },
    });
    await issue(undefined, {
      op: "script",
      action: {
        kind: "edit",
        base: 1,
        section: "hook",
        text: "A late visitor arrives.",
        reason: "Clarify opening",
      },
    });
    await page.getByRole("button", { name: "Timeline: Main" }).click();
    await menu.getByRole("button", { name: "Compare Merge source" }).click();
    const review = menu.locator(".timeline-review");
    await review.getByText(/The light follows them/).waitFor();
    assert.match(await review.innerText(), /Current · creator · revision 1: The door closes/);
    assert.match(
      await review.innerText(),
      /Take from Merge source · creator · revision 1: A visitor arrives/,
    );
    await review.getByLabel(/Take from Merge source.*The light follows them/).check();
    await review.getByLabel("Reason for merge").fill("Keep the new ending");
    await issue(fork.event, {
      op: "script",
      action: {
        kind: "edit",
        base: 2,
        section: "ending",
        text: "The light goes out.",
        reason: "Revise close",
      },
    });
    await review.getByRole("button", { name: "Approve selected sections" }).click();
    await menu.getByText("Change unavailable or comparison expired. Review again.").waitFor();
    await menu.getByRole("button", { name: "Compare Merge source" }).click();
    await review.getByLabel(/Take from Merge source.*The light goes out/).check();
    await review.getByLabel("Reason for merge").fill("Keep the revised ending");
    await review.getByRole("button", { name: "Approve selected sections" }).click();
    await menu.getByText("Change saved.").waitFor();
    const main = await app.execute({ op: "open" });
    const feed = await app.execute({ op: "feed", scope: main.scope, after: 0 });
    const revision = feed.events.findLast((event) => event.script)?.script.history.at(-1);
    assert.equal(revision.lines.hook, "A late visitor arrives.");
    assert.equal(revision.lines.ending, "The light goes out.");
    assert.equal(revision.merge.timeline, fork.event);
    assert.deepEqual(revision.merge.sections.ending, { author: "creator", revision: 3 });
    await issue(undefined, { op: "script", action: { kind: "approve", base: revision.id } });
    const exported = await app.execute({ op: "export", scope: main.scope, revision: revision.id });
    assert.equal(exported.kind, "export");
    assert.ok(exported.text.includes("The light goes out."));
    await service.close();
    serviceClosed = true;
    await app.close();
    appClosed = true;
    app = await openApp(dir);
    appClosed = false;
    service = await listen(app);
    serviceClosed = false;
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.getByText("Parent after fork", { exact: true }).waitFor();
    await page.locator("#openScript").click();
    await page.locator("#scriptEnding").waitFor();
    assert.equal(await page.locator("#scriptHook").inputValue(), "A late visitor arrives.");
    assert.equal(await page.locator("#scriptEnding").inputValue(), "The light goes out.");
    await page.locator("#scriptEnding").fill("The light goes out. Local draft.");
    await page.getByRole("button", { name: "Timeline: Main" }).click();
    await menu.getByRole("button", { name: "Merge source", exact: true }).waitFor();
    await page.screenshot({ path: "/tmp/tolkito-timelines-recovery-11.png" });
    page.once("dialog", (dialog) => dialog.accept());
    await menu.getByRole("button", { name: "Remove Alternative" }).click();
    await menu
      .getByRole("button", { name: "Alternative", exact: true })
      .waitFor({ state: "detached" });
    assert.equal(
      await page.locator("#scriptEnding").inputValue(),
      "The light goes out. Local draft.",
    );
    page.once("dialog", (dialog) => dialog.accept());
    await menu.getByRole("button", { name: "Remove Merge source" }).click();
    await menu.getByText("Change saved.").waitFor();
    await menu
      .getByRole("button", { name: "Merge source", exact: true })
      .waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector("#scriptEnding").value === "");
    await page
      .getByText(
        "A source was withdrawn. Local script changes were discarded to remove its content.",
      )
      .waitFor();
    const revoked = await app.execute({ op: "open", timeline: fork.event });
    assert.equal(revoked.kind, "error");
    await page.reload();
    await page.getByRole("button", { name: "Timeline: Main" }).waitFor();
    await page.locator("#openScript").click();
    await page.locator("#scriptEnding").waitFor();
    assert.notEqual(await page.locator("#scriptEnding").inputValue(), "The light goes out.");
    const withdrawnExport = await app.execute({
      op: "export",
      scope: main.scope,
      revision: revision.id,
    });
    assert.equal(withdrawnExport.kind, "error");
    await page.getByRole("button", { name: "Timeline: Main" }).click();
    await menu.getByRole("button", { name: "Fork timeline" }).waitFor();
    assert.equal(await menu.getByRole("button", { name: "Merge source", exact: true }).count(), 0);
    assert.equal(await menu.getByRole("button", { name: "Alternative", exact: true }).count(), 0);
    console.log("11 Chromium fork, switching, review, merge, restart and revocation passed");
  } finally {
    await browser.close();
    if (!serviceClosed) await service.close();
    if (!appClosed) await app.close();
    await rm(dir, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
