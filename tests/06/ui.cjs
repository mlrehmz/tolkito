const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

// A scripted local provider drives the built application; no model or external requests.
(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const directory = await mkdtemp(join(tmpdir(), "tolkito-direction-ui-"));
  const calls = [];
  let holdNext = false;
  let releaseHeld;
  const held = new Promise((resolve) => {
    releaseHeld = resolve;
  });
  const app = await openApp(directory, undefined, {
    model: "scripted-local",
    async *stream({ text }) {
      calls.push(text);
      const peerCall =
        text.startsWith("Recipient: Writer · Stage: defense") && text.includes("Consult <Role>")
          ? "\nConsult Editor: Does the opening deliver the promise?"
          : "";
      yield {
        type: "delta",
        text: `Creative proposal ${calls.length}: ${text.slice(-40)}${calls.length === 1 ? "\nVolunteer: Verify the gardening claim" : ""}${peerCall}`,
        sequence: 1,
      };
      if (holdNext) {
        holdNext = false;
        await held;
      }
      yield { type: "done", tokens: 12 };
    },
  });
  const service = await listen(app);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(3000);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === service.origin ? route.continue() : route.abort(),
    );
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.locator("#openScript").click();
    await page.getByRole("button", { name: "How the team learns", exact: true }).click();
    const draft = await page.locator("#draft").boundingBox();
    const inspector = await page.locator("#evolutionBody").boundingBox();
    assert.ok(draft && inspector && draft.x + draft.width <= inspector.x + 1);
    await page
      .locator("#evolutionBody")
      .getByRole("button", { name: "Close How the team learns", exact: true })
      .click();
    await page.locator("#draftClose").click();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#direction").fill("@Director What are you doing right now?");
    await page.locator("#send").click();
    const status = page.locator("article[data-task]").last();
    await status.getByText("No team plan is running.", { exact: false }).waitFor();
    assert.equal(await page.locator("#files button").count(), 0);
    await status.getByRole("button", { name: "Open team plan" }).click();
    assert.equal(await page.getByLabel("Format").inputValue(), "Shorts");
    assert.equal(await page.getByLabel("Collaboration mode").isDisabled(), true);
    await page.getByLabel("Intent", { exact: true }).fill("Make a surprising gardening short");
    await page.locator(".advanced-limit summary").click();
    await page.getByLabel("Generation limit").fill("14");
    await page.getByRole("button", { name: "Use brief", exact: true }).click();
    await page.locator("#pendingDecision").getByText("Confirm brief", { exact: true }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Ask Director for plan", exact: true }).isVisible(),
      true,
    );
    await page.locator("#directionToggle").click();
    assert.equal(await page.getByLabel("Format").isVisible(), false);
    assert.equal(
      await page.getByRole("button", { name: "Accept", exact: true }).isVisible(),
      false,
    );
    assert.equal(await page.locator("#decisionAlert").isVisible(), true);
    assert.match(await page.locator("#decisionSummary").innerText(), /Confirm brief/);
    await page.locator("#reviewDecision").click();
    assert.equal(await page.getByRole("button", { name: "Accept", exact: true }).isVisible(), true);
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    assert.match(await page.locator("#decisionPreview").innerText(), /gardening/);
    assert.equal(await page.locator("#directionBody").isVisible(), true);
    assert.equal(await page.getByLabel("Generation limit").isDisabled(), true);
    await page.getByRole("button", { name: "Plan & manual controls", exact: true }).click();
    assert.equal(
      await page.getByRole("button", { name: "Invite contribution", exact: true }).isDisabled(),
      true,
    );
    await page.getByLabel("Manual plan JSON").fill("{");
    await page.getByLabel("Reason for revision").fill("Test manual fallback");
    await page.getByRole("button", { name: "Assign plan manually", exact: true }).click();
    assert.match(await page.locator("#directionNotice").innerText(), /valid JSON/);
    await page.getByLabel("Manual plan JSON").fill("[]");
    for (let i = 0; i < 3; i++) {
      await page.getByRole("button", { name: "Assign plan manually", exact: true }).click();
      await page.waitForFunction(
        (attempt) =>
          document
            .querySelector("#directionStatus")
            .textContent.includes(
              attempt === 2 ? "Repairs exhausted" : `Repairs left ${2 - attempt}`,
            ),
        i,
      );
    }
    assert.match(
      await page.locator("#directionStatus").innerText(),
      /manual assignment or template/,
    );
    await page.getByRole("button", { name: "Use Shorts template", exact: true }).click();
    await page.locator("#pendingDecision").getByText("Confirm brief", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Ask Director for plan", exact: true }).click();
    await page.locator("#pendingDecision").getByText("Approve planning", { exact: true }).waitFor();
    assert.equal(calls.length, 0, "Planning waits for explicit approval");
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await page.getByRole("button", { name: "Use Shorts template", exact: true }).click();
    await page.locator("#pendingDecision").getByText("Confirm brief", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await page.locator("#pendingDecision").getByText("Choose direction", { exact: true }).waitFor();
    assert.equal(
      calls.length,
      2,
      "Independent Writer and Critic proposals precede the direction gate",
    );
    assert.equal(await page.locator(".studio-message").count(), 2);
    assert.match(
      await page.locator(".studio-message").first().innerText(),
      /Studio → Writer[\s\S]*Scheduled · writer/,
    );
    await page.locator('[data-close-context="directionBody"]').click();
    await page.locator("article[data-task] details").first().locator("summary").click();
    assert.match(
      await page.locator("article[data-task] details pre").first().innerText(),
      /gardening/,
    );
    await page.locator("#reviewDecision").click();
    assert.equal(
      await page
        .getByRole("button", { name: "Investigate writer · Writer", exact: true })
        .isVisible(),
      true,
    );
    await page.getByRole("button", { name: "Investigate writer · Writer", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll("article[data-task]:not(.workspace-status) .turn-state")
          .length === 3 &&
        [
          ...document.querySelectorAll("article[data-task]:not(.workspace-status) .turn-state"),
        ].every((node) => node.textContent === "Saved"),
    );
    assert.equal(calls.length, 3);
    assert.match(calls[2], /Verify the gardening claim/);
    assert.equal(await page.locator("#directionOffers").isVisible(), false);
    await page.getByRole("button", { name: "Discuss", exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector("#directionStatus").textContent.includes("Discussion requested"),
    );
    assert.equal(
      await page
        .locator("#pendingDecision")
        .getByText("Choose direction", { exact: true })
        .isVisible(),
      true,
    );
    await page.getByLabel("Intent", { exact: true }).fill("An unsent refinement");
    await page.getByLabel("Collaboration mode").selectOption("supervised");
    await page.waitForFunction(
      () => document.querySelector("#studioDirection").dataset.mode === "supervised",
    );
    assert.equal(
      await page.getByLabel("Intent", { exact: true }).inputValue(),
      "An unsent refinement",
    );
    await page.getByLabel("Collaboration mode").selectOption("collaborative");
    await page.waitForFunction(
      () => document.querySelector("#studioDirection").dataset.mode === "collaborative",
    );
    await page.locator("#pendingDecision").getByText("Choose direction", { exact: true }).waitFor();
    await page.getByLabel("Participant", { exact: true }).selectOption("Editor");
    await page.getByLabel("Contribution", { exact: true }).selectOption("subscribe");
    assert.equal(
      await page.getByLabel("Target stage").locator('option[value="writer"]').count(),
      0,
    );
    await page.getByLabel("Target stage").selectOption("revision");
    await page.getByRole("button", { name: "Subscribe to stage", exact: true }).click();
    await page.getByLabel("Contribution", { exact: true }).selectOption("challenge");
    await page.getByLabel("Target stage").selectOption("writer");
    await page
      .getByLabel("Contribution purpose")
      .fill("Test the opening against the audience effect");
    await page.getByRole("button", { name: "Invite contribution", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll("article[data-task]:not(.workspace-status) .turn-state")
          .length === 4 &&
        [
          ...document.querySelectorAll("article[data-task]:not(.workspace-status) .turn-state"),
        ].every((node) => node.textContent === "Saved"),
    );
    assert.match(calls[3], /Writer · writer/);
    await page
      .getByLabel("Decision or unresolved issue")
      .fill("The audience effect remains unresolved");
    await page.getByRole("button", { name: "Request further critique", exact: true }).click();
    await page
      .locator("article.creator .speech")
      .filter({ hasText: "The audience effect remains unresolved" })
      .waitFor();
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await page.locator("#pendingDecision").getByText("Approve decision", { exact: true }).waitFor();
    assert.equal(calls.length, 12, "Seven stages, three invitations, and a two-call consultation");
    const consultation = page
      .locator("article.studio-message")
      .filter({ hasText: "Writer → Editor" });
    assert.match(
      await consultation.innerText(),
      /Consultation requested · Does the opening deliver the promise\?/,
    );
    const response = page.locator("article.studio-message").filter({ hasText: "Editor → Writer" });
    assert.match(await response.innerText(), /Consultation reply delivered/);
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    assert.match(await page.locator("#decisionPreview").innerText(), /Creative proposal/);
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector("#directionStatus").textContent.startsWith("Decided"),
    );
    assert.equal(await page.locator("#pendingDecision").isVisible(), false);
    await page
      .getByLabel("Decision or unresolved issue")
      .fill("Use the first direction and keep the dissent");
    await page.getByRole("button", { name: "Finish manually", exact: true }).click();
    await page
      .locator("article.creator .speech")
      .filter({ hasText: "Use the first direction and keep the dissent" })
      .waitFor();
    await page.getByRole("button", { name: "Skip interview · use defaults", exact: true }).click();
    await page.locator("#pendingDecision").getByText("Confirm brief", { exact: true }).waitFor();
    assert.equal(
      await page.getByLabel("Intent", { exact: true }).inputValue(),
      "Create an engaging original short",
    );
    assert.match(await page.locator("#directionStatus").innerText(), /12\/14 generations/);
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector("#directionStatus").textContent.startsWith("Rejected"),
    );
    await page.getByRole("button", { name: "Use Shorts template", exact: true }).click();
    await page.locator("#pendingDecision").getByText("Confirm brief", { exact: true }).waitFor();
    holdNext = true;
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    const runningAttempt = page
      .locator("article[data-task]")
      .filter({
        has: page.locator(".turn-state").filter({ hasText: "Generating" }),
      })
      .last();
    await runningAttempt.waitFor();
    const attemptId = await runningAttempt.getAttribute("data-task");
    const studioAttempt = page.locator(`article[data-task="${attemptId}"]`);
    assert.equal(
      await studioAttempt.getByRole("button", { name: "Redirect", exact: true }).count(),
      0,
    );
    await page.locator('[data-close-context="directionBody"]').click();
    await studioAttempt.getByRole("button", { name: "Pause", exact: true }).click();
    releaseHeld();
    await studioAttempt.locator(".turn-state").filter({ hasText: "Paused" }).waitFor();
    assert.equal(
      await studioAttempt.getByRole("button", { name: "Resume", exact: true }).isDisabled(),
      true,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    console.log(
      JSON.stringify({
        passed:
          "06 brief, bounded debate, approvals, mode switch, issue, manual fallback and mobile controls",
        dispatches: calls.length,
      }),
    );
  } finally {
    releaseHeld();
    await browser.close();
    await service.close();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
