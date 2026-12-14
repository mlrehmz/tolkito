const assert = require("node:assert/strict");
const { mkdtemp, mkdir, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

// Real local application and Chromium; no live model or external connection.
(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const directory = await mkdtemp(join(tmpdir(), "tolkito-evolution-ui-"));
  const calls = [];
  const provider = {
    model: "scripted-local",
    local: true,
    async *stream(input) {
      calls.push(input);
      yield { type: "delta", text: "SCOPED_OUTPUT · مرحبا", sequence: 1 };
      yield { type: "done", tokens: 8 };
    },
  };
  const app = await openApp(directory, undefined, provider);
  const service = await listen(app);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    let reads = 0;
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin !== service.origin) return route.abort();
      if (
        route.request().url().endsWith("/api") &&
        route.request().postDataJSON()?.op === "experiments"
      )
        reads++;
      return route.continue();
    });
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.locator("#workspace").waitFor({ state: "visible" });
    assert.equal(
      await page.locator("#evolution").count(),
      1,
      "Explicit experiment workspace exists",
    );
    assert.equal(reads, 0, "No metadata fetch on room open");
    await page.getByRole("button", { name: "How the team learns", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector("#evolution").dataset.loaded === "true",
    );
    assert.equal(reads, 1);
    assert.equal(calls.length, 0, "Opening experiments never spends");
    assert.equal(await page.getByLabel("Task-local tactic").isVisible(), true);
    assert.equal(
      await page.getByLabel("Expected improvement and falsifiable hypothesis").isVisible(),
      false,
    );
    await page.getByText("Propose an improvement", { exact: true }).focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page.getByLabel("Expected improvement and falsifiable hypothesis").isVisible(),
      true,
    );
    assert.equal(await page.getByLabel("Before", { exact: true }).isVisible(), false);
    await page.getByText("2. Exact behavior change", { exact: true }).click();
    await page.getByText("3. Comparison plan and limits", { exact: true }).click();
    await page.getByLabel("After", { exact: true }).fill("A retained experimental draft");
    await page.getByText("Propose an improvement", { exact: true }).click();
    assert.equal(await page.getByLabel("After", { exact: true }).isVisible(), false);
    await page.getByText("Propose an improvement", { exact: true }).click();
    assert.equal(
      await page.getByLabel("After", { exact: true }).inputValue(),
      "A retained experimental draft",
      "Collapsing advanced controls retains the proposal draft",
    );
    await page.getByText("3. Comparison plan and limits", { exact: true }).click();
    await page.locator("#evolutionPropose").click();
    assert.equal(
      await page.getByLabel("Target competency", { exact: true }).isVisible(),
      true,
      "Required-field validation reveals collapsed fields so the creator can recover",
    );
    assert.equal(calls.length, 0, "Revealing and validating a proposal never spends");
    assert.match(await page.locator("#evolutionBaseline").textContent(), /Writer/);
    assert.equal(await page.locator("#evolutionPropose").isEnabled(), true);
    const opened = await app.execute({ op: "open" });
    assert.equal(opened.kind, "room");
    const sent = await app.execute({
      op: "send",
      scope: opened.scope,
      id: "ui-evolution-production",
      expected: opened.cursor,
      text: "Write a short scene about a late bus",
      recipients: ["Writer"],
    });
    assert.equal(sent.kind, "receipt");
    await page.waitForFunction(
      () => document.querySelectorAll("#evolutionSource option").length === 2,
    );
    const sourceId = await page.locator("#evolutionSource option").last().getAttribute("value");
    assert.equal(calls.length, 1);
    await page.locator("#evolutionSource").selectOption(sourceId);
    await page.locator("#evolutionTactic").fill("Used a scene-first opening only for this task");
    await page.getByRole("button", { name: "Record observation", exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionNotice").textContent.startsWith("Saved."),
    );
    assert.equal(reads, 1, "Observation receipt and invalidation do not auto-fetch metadata");
    await page.locator("#evolutionRefresh").click();
    await page
      .locator(`#evolutionEvidence option[value="${sourceId}"]`)
      .waitFor({ state: "attached" });
    await page.locator("#evolutionEvidence").selectOption(sourceId);
    await page.locator("#evolutionBaseline").selectOption("Writer:1");
    await page.locator("#evolutionAuthor").selectOption(sourceId);
    const fields = {
      Hypothesis: "An opening scene improves clarity for mystery Shorts",
      Counterexample: "A brief explicitly requiring a question loses its question",
      Risk: "Scene-first may obscure the premise",
      Before:
        "Name the base version for proposed script changes; preserve the creator's constraints.",
      After: "",
      Target: "Clear mystery openings",
      Protected: "Originality and required format",
      Constraints: "Honor explicit question requirements",
      Decision: "Reject if the required opening disappears",
      Model: "scripted-local",
      Inputs: "A mystery at an empty bus stop",
    };
    for (const [id, text] of Object.entries(fields))
      await page.locator(`#evolution${id}`).fill(text);
    await page.locator("#evolutionInputs").fill(`${fields.Inputs}\nA second bounded input`);
    await page.locator("#evolutionPropose").click();
    assert.match(await page.locator("#evolutionNotice").textContent(), /two calls per input/);
    assert.equal(calls.length, 1);
    await page.locator("#evolutionInputs").fill(fields.Inputs);
    await page.locator("#evolutionPropose").click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionNotice").textContent.startsWith("Saved."),
    );
    assert.equal(calls.length, 1, "Proposal does not dispatch");
    const beforeProposalRead = reads;
    await page.locator("#evolutionRefresh").click();
    const study = page.locator("#evolutionStudies section[data-study]").first();
    await study.waitFor();
    assert.match(await study.textContent(), /proposed/);
    await study.locator("summary").focus();
    await page.keyboard.press("Enter");
    assert.match(
      await study.locator("pre").textContent(),
      /Removed[\s\S]*Name the base version[\s\S]*None \(removal\)/,
    );
    assert.match(
      await study.locator("pre").textContent(),
      /Baseline manifest and dependencies[\s\S]*Candidate manifest/,
    );
    assert.equal(reads, beforeProposalRead + 1);
    await study.getByRole("button", { name: "Authorize exact experiment", exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionNotice").textContent.startsWith("Saved."),
    );
    assert.equal(calls.length, 1, "Consent alone does not dispatch");
    await page.locator("#evolutionRefresh").click();
    await study
      .getByRole("button", { name: "Run authorized local comparison", exact: true })
      .waitFor();
    await study
      .getByRole("button", { name: "Run authorized local comparison", exact: true })
      .click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionNotice").textContent.startsWith("Saved."),
    );
    const deadline = Date.now() + 5000;
    let status;
    while (Date.now() < deadline) {
      const projection = await app.execute({ op: "experiments", scope: opened.scope });
      status = projection.view?.studies[0]?.status;
      if (["sealed", "failed"].includes(status)) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(status, "sealed");
    await page.locator("#evolutionRefresh").click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionStudies h3").textContent.includes("sealed"),
    );
    assert.equal(calls.length, 3, "One input produces exactly two isolated calls");
    const feed = await app.execute({ op: "feed", scope: opened.scope, after: 0 });
    assert.equal(feed.kind, "feed");
    assert(
      feed.events
        .filter((event) => event.type === "evolution")
        .every((event) => !event.text && !event.evolution),
    );
    assert.doesNotMatch(await page.locator("#evolutionStudies").textContent(), /SCOPED_OUTPUT/);
    assert.equal(
      await page.locator("#feed article[data-task]").count(),
      1,
      "Experiment attempts do not enter history",
    );
    assert.equal(
      await page.locator("#evolutionSource option").count(),
      2,
      "Experiment output never becomes observation evidence",
    );
    assert.equal(await study.getByRole("button", { name: /promot/i }).count(), 0);
    await study.getByRole("button", { name: "Dispose experiment", exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionNotice").textContent.startsWith("Saved."),
    );
    await page.locator("#evolutionRefresh").click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionStudies").textContent.includes("disposed"),
    );
    const current = await app.execute({ op: "experiments", scope: opened.scope });
    const writer = current.view.stable.find((item) => item.role === "Writer");
    await page.locator("#evolutionField").selectOption("persona");
    await page.locator("#evolutionBefore").fill(writer.persona);
    await page
      .locator("#evolutionAfter")
      .fill(`${writer.persona} Prefer concrete scenes for this experiment.`);
    await page.locator("#evolutionPropose").click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionNotice").textContent.startsWith("Saved."),
    );
    await page.locator("#evolutionRefresh").click();
    const protectedStudy = page
      .locator("#evolutionStudies section[data-study]")
      .filter({ has: page.locator('[data-action="authorize"]') });
    await protectedStudy.waitFor();
    await protectedStudy
      .getByRole("button", { name: "Authorize exact experiment", exact: true })
      .click();
    assert.match(
      await page.locator("#evolutionNotice").textContent(),
      /Explicit protected persona approval is required/,
    );
    assert.equal(calls.length, 3);
    await protectedStudy.getByLabel("Approve protected persona change").check();
    await protectedStudy
      .getByRole("button", { name: "Authorize exact experiment", exact: true })
      .click();
    await page.waitForFunction(() =>
      document.querySelector("#evolutionNotice").textContent.startsWith("Saved."),
    );
    await page.locator("#evolutionRefresh").click();
    await page
      .getByRole("button", { name: "Run authorized local comparison", exact: true })
      .waitFor();
    assert.equal(calls.length, 3, "Identity consent still makes no model requests");
    await mkdir(join(process.cwd(), "Vault/logs/web09"), { recursive: true });
    await page.screenshot({ path: join(process.cwd(), "Vault/logs/web09/desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    assert.equal(
      await page.locator("#evolutionHypothesis").inputValue(),
      fields.Hypothesis,
      "Metadata refresh and viewport changes retain drafts",
    );
    await mkdir(join(process.cwd(), "Vault/logs/web09"), { recursive: true });
    await page.screenshot({ path: join(process.cwd(), "Vault/logs/web09/mobile.png") });
    await writeFile(
      join(process.cwd(), "Vault/logs/web09/result.json"),
      JSON.stringify({
        passed:
          "09 explicit metadata, observation, exact rule removal, consent, sealed local pair and disposal",
        reads,
        calls: calls.length,
      }),
    );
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
