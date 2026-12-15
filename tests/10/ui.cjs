const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const dir = await mkdtemp(join(tmpdir(), "tolkito-review-"));
  let count = 0;
  const app = await openApp(dir, undefined, {
    model: "scripted",
    local: true,
    async *stream() {
      yield { type: "delta", sequence: 1, text: `Output ${++count}` };
      yield { type: "done", tokens: 3 };
    },
  });
  const service = await listen(app);
  const browser = await chromium.launch();
  try {
    const { scope } = await app.execute({ op: "open" });
    const issue = async (request) => {
      const { cursor } = await app.execute({ op: "open" });
      const result = await app.execute({ scope, expected: cursor, id: randomUUID(), ...request });
      assert.equal(result.kind, "receipt");
      return result.event;
    };
    const evolve = (action) => issue({ op: "evolve", action });
    await issue({ op: "send", text: "A scene", recipients: ["Writer"] });
    let source;
    for (let i = 0; i < 100 && !source; i++) {
      const feed = await app.execute({ op: "feed", scope, after: 0 });
      source = feed.events.find((ev) => ev.type === "completed")?.event;
      if (!source) await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(source);
    await evolve({ kind: "observe", source, tactic: "Scene" });
    const id = await evolve({
      kind: "propose",
      role: "Writer",
      base: 1,
      author: "creator",
      evidence: [source],
      hypothesis: "A vivid scene",
      counterexample: "A question may be required",
      risk: "Too much detail",
      field: "instruction",
      before: "",
      after: "Start with an event.",
      budget: 2000,
      plan: {
        target: "Fresh opening",
        protected: "Clarity",
        constraints: "Respect requested opening",
        decision: "Blind review",
        model: "scripted",
        inputs: ["Open at a dark station."],
        limit: 2,
      },
    });
    await evolve({ kind: "authorize", id, identity: false });
    await evolve({ kind: "run", id });
    let sealed = false;
    for (let i = 0; i < 100 && !sealed; i++) {
      sealed =
        (await app.execute({ op: "experiments", scope })).view.studies[0]?.status === "sealed";
      if (!sealed) await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(sealed);
    const page = await browser.newPage({ viewport: { width: 1024, height: 760 } });
    page.setDefaultTimeout(10000);
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.getByRole("button", { name: "How the team learns", exact: true }).click();
    assert.equal(
      await page.getByLabel("Expected improvement and falsifiable hypothesis").isVisible(),
      false,
      "Reviewing a completed experiment does not require opening the proposal form",
    );
    await page.getByRole("button", { name: "Open comparison", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Behavior evaluation" });
    await modal.getByText("Open at a dark station.", { exact: true }).waitFor();
    const view = await modal.innerText();
    assert.doesNotMatch(view, /A vivid scene|Writer|Variant was|baseline/i);
    const variant = view.includes("A\nOutput 3") ? "A" : "B";
    for (const label of ["Overall choice", "Coherence", "Brief adherence", "Personal preference"])
      await modal.getByLabel(label, { exact: true }).selectOption(variant);
    await modal
      .getByLabel("Originality", { exact: true })
      .selectOption(variant === "A" ? "B" : "A");
    await modal.getByRole("button", { name: "Record judgment" }).click();
    await modal.getByText("Hypothesis", { exact: false }).waitFor();
    await modal.getByText(/Baseline-favoring or Neither dimensions: Case 1: Originality/).waitFor();
    await modal
      .getByLabel("Promote reviewed version reason")
      .fill("Use the more grounded scene; retain the baseline's originality advantage.");
    await modal.getByRole("button", { name: "Promote reviewed version", exact: true }).click();
    await modal.getByText("This evidence cannot authorize promotion.").waitFor();
    await modal.getByRole("button", { name: "Close evaluation" }).click();
    await page.locator("#evolutionRefresh").click();
    await page.getByRole("button", { name: "Releases and recovery" }).click();
    await modal.getByText(/release 2 · selected 1/).waitFor();
    await modal.getByLabel("Activate in this project reason").fill("Adopt tested guidance");
    await modal.getByRole("button", { name: "Activate in this project", exact: true }).click();
    await modal.getByText(/release 2 · selected 2/).waitFor();
    assert.equal(count, 3);
    console.log("10 Chromium blind review, promotion and activation passed");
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
