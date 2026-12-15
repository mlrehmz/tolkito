const assert = require("node:assert/strict");
const { mkdtemp, mkdir, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

// Real Chromium and the local application; every provider response remains scripted.
// Scaffold review: service boundaries stay authoritative, tabs share only the session,
// and failures must retain creator input without displaying a successful save.
(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const directory = await mkdtemp(join(tmpdir(), "tolkito-script-ui-"));
  const calls = [];
  const provider = {
    model: "scripted-local",
    async *stream({ text }) {
      calls.push(text);
      yield {
        type: "delta",
        text: `Café proposal ${calls.length} · مرحبا\nA measured ending.`,
        sequence: 1,
      };
      yield { type: "done", tokens: 12 };
    },
  };
  let app = await openApp(directory, undefined, provider);
  let service = await listen(app);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => console.error(error.message));
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === service.origin ? route.continue() : route.abort(),
    );
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.locator("#toggleDraft").click();
    assert.equal(await page.locator("#script").count(), 1, "Script controls are present");
    assert.equal(
      await page.locator("#scriptEmpty").isVisible(),
      true,
      "An unfinished direction explains how to start a script",
    );
    assert.equal(
      await page.locator("#scriptForm").isHidden(),
      true,
      "Script fields stay out of the way until direction is agreed",
    );
    await page.locator("#directionToggle").click();
    await page.getByLabel("Intent", { exact: true }).fill("A 45 second coffee story");
    await page.locator(".advanced-limit summary").click();
    await page.getByLabel("Generation limit").fill("16");
    await page.getByRole("button", { name: "Use brief", exact: true }).click();
    await page.locator("#pendingLabel").getByText("Confirm brief", { exact: true }).waitFor();
    await page.locator("#acceptDecision").click();
    await page.locator("#pendingLabel").getByText("Choose direction", { exact: true }).waitFor();
    await page.locator("#acceptDecision").click();
    await page.locator("#pendingLabel").getByText("Approve decision", { exact: true }).waitFor();
    await page.locator("#acceptDecision").click();
    await page.waitForFunction(() =>
      document.querySelector("#directionStatus").textContent.startsWith("Decided"),
    );
    assert.equal(await page.locator("#scriptEmpty").isHidden(), true);
    assert.equal(
      await page.locator("#scriptForm").isVisible(),
      true,
      "An agreed direction reveals the first script editor",
    );
    await page.locator('[data-close-context="directionBody"]').click();
    const lines = {
      hook: "  Écoute, un café ?\n",
      body: "مرحبا بكم\nDarija et français: très bien.",
      ending: "C’est tout !  ",
    };
    await page.locator("#scriptHook").fill(lines.hook);
    await page.locator("#scriptBody").fill(lines.body);
    await page.locator("#scriptEnding").fill(lines.ending);
    await page.locator("#scriptReason").fill("Keep the agreed coffee story and its pauses");
    await page.locator("#scriptCreate").click();
    await page.waitForFunction(() => document.querySelector("#script").dataset.head === "1");
    assert.match(await page.locator("#scriptState").innerText(), /draft|saved/i);
    assert.match(await page.locator("#scriptHistory").textContent(), /creator[\s\S]*coffee story/i);
    for (const [section, text] of Object.entries(lines)) {
      assert.equal(
        await page.locator(`#script${section[0].toUpperCase()}${section.slice(1)}`).inputValue(),
        text,
      );
    }
    assert.equal(await page.locator("#scriptBody").getAttribute("dir"), "auto");
    const second = await context.newPage();
    second.setDefaultTimeout(5000);
    await second.goto(service.origin);
    await second.locator("#workspace").waitFor({ state: "visible" });
    if (await second.locator("#draft").isHidden()) await second.locator("#toggleDraft").click();
    await second.waitForFunction(() => document.querySelector("#script").dataset.head === "1");
    assert.equal(await second.locator("#scriptHook").inputValue(), lines.hook);
    const head = async (revision, tab = page) => {
      await tab.waitForFunction(
        (value) => document.querySelector("#script").dataset.head === String(value),
        revision,
      );
    };
    const save = async (section, text, reason, revision, tab = page) => {
      await tab.locator("#scriptSection").selectOption(section);
      await tab.locator(`#script${section[0].toUpperCase()}${section.slice(1)}`).fill(text);
      await tab.locator("#scriptReason").fill(reason);
      await tab.locator("#scriptSave").click();
      await head(revision, tab);
    };
    const events = async () => {
      const opened = await app.execute({ op: "open" });
      assert.equal(opened.kind, "room");
      const all = [];
      let cursor = 0;
      while (cursor < opened.cursor) {
        const result = await app.execute({ op: "feed", scope: opened.scope, after: cursor });
        assert.equal(result.kind, "feed");
        all.push(...result.events);
        cursor = all.at(-1).cursor;
      }
      return all;
    };
    const projection = async () => {
      return (await events()).findLast((event) => event.script).script;
    };
    const decisionSource = (await projection()).history[0].source;
    const generate = async (role, instruction) => {
      const previous = (await events()).filter((event) => event.type === "completed").length;
      await page.locator("#direction").fill(`@${role} ${instruction}`);
      await page.locator("#send").click();
      await page.waitForFunction(
        (count) =>
          document.querySelectorAll("article[data-task] .turn-state").length > count &&
          [...document.querySelectorAll("article[data-task] .turn-state")].filter(
            (node) => node.textContent === "Saved",
          ).length > count,
        previous,
      );
      return (await events()).findLast(
        (event) => event.type === "completed" && event.role === role,
      );
    };
    const pendingBody = "My unsaved body · نص لم يُحفظ";
    await page.locator("#scriptBody").fill(pendingBody);
    await save("hook", "Écoute, café noir ?", "Make the opening direct", 2);
    assert.equal(
      await page.locator("#scriptBody").inputValue(),
      pendingBody,
      "Saving Hook preserves an unsaved Body",
    );
    assert.match(
      await page.locator("#scriptState").innerText(),
      /Unsaved.*Body/,
      "The save status names the section that still needs saving",
    );
    assert.match(
      await page.locator("#scriptNotice").innerText(),
      /Hook saved.*Body.*unsaved/i,
      "The receipt does not claim every section was saved",
    );
    assert.equal(
      await page.locator("#scriptApprove").isDisabled(),
      true,
      "A saved Hook cannot approve the remaining unsaved Body",
    );
    await page.locator("#scriptBase").selectOption("2");
    let loadWarning = "";
    page.once("dialog", async (dialog) => {
      loadWarning = dialog.message();
      await dialog.dismiss();
    });
    await page.locator("#scriptLoad").click();
    assert.match(loadWarning, /unsaved/i);
    assert.equal(
      await page.locator("#scriptBody").inputValue(),
      pendingBody,
      "Declining revision load keeps the creator's unsaved text",
    );
    assert.equal(await page.locator("#scriptApprove").isDisabled(), true);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#scriptLoad").click();
    assert.equal(
      await page.locator("#scriptBody").inputValue(),
      lines.body,
      "Confirming revision load replaces local changes with saved text",
    );
    assert.equal(
      await page.locator("#scriptApprove").isDisabled(),
      false,
      "Loading the current saved revision clears all dirty section flags",
    );
    await save("ending", "Merci, à bientôt !", "Keep a formal ending", 3);
    await save("body", lines.body, "Confirm the bilingual pacing", 4);
    await head(4, second);
    const writer = await generate(
      "Writer",
      "Suggest a new hook, keeping the spoken wording exact.",
    );
    const editor = await generate("Editor", "Suggest body pacing only; retain the creator hook.");
    for (const completed of [writer, editor]) {
      assert.equal(
        (await events()).findLast((event) => event.task === completed.task && event.generation)
          .generation.scriptBase,
        4,
      );
    }
    const propose = async (source, section, reason) => {
      const prior = (await projection()).proposals.length;
      await page.locator("#scriptSource").selectOption(source.event);
      await page.locator("#scriptBase").selectOption("4");
      await page.locator("#scriptSection").selectOption(section);
      await page.locator("#scriptReason").fill(reason);
      await page.locator("#scriptPropose").click();
      await page.waitForFunction(
        (count) =>
          document.querySelectorAll("#scriptProposals section[data-proposal]").length > count,
        prior,
      );
      return (await projection()).proposals.at(-1);
    };
    const hookProposal = await propose(writer, "hook", "Writer offers a sharper opening");
    const bodyProposal = await propose(editor, "body", "Editor separates the bilingual beats");
    await save(
      "hook",
      "Human hook v5 · القهوة أولاً",
      "Creator keeps the personal opening",
      5,
      second,
    );
    await head(5);
    const proposal = (id, tab = page) =>
      tab.locator(`#scriptProposals section[data-proposal="${id}"]`);
    assert.equal(
      await proposal(hookProposal.id).locator('[data-script-action="accept"]').isDisabled(),
      true,
    );
    assert.match(await proposal(hookProposal.id).textContent(), /Human hook v5/);
    assert.match(await proposal(hookProposal.id).textContent(), /Écoute, café noir/);
    assert.equal((await projection()).history.at(-1).lines.hook, "Human hook v5 · القهوة أولاً");
    await proposal(bodyProposal.id).locator('[data-script-action="refresh"]').click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#scriptProposals [data-script-action="accept"]:not(:disabled)')
          .length === 1,
    );
    const refreshed = (await projection()).proposals.at(-1);
    assert.equal(refreshed.base, 5);
    assert.equal(refreshed.author, "Editor");
    assert.equal(refreshed.source, editor.event);
    await save("ending", "Formal ending v6.", "Recheck review after a separate edit", 6, second);
    await head(6);
    assert.equal(
      await proposal(refreshed.id).locator('[data-script-action="accept"]').isDisabled(),
      true,
    );
    await proposal(refreshed.id).locator('[data-script-action="refresh"]').click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#scriptProposals [data-script-action="accept"]:not(:disabled)')
          .length === 1,
    );
    const current = (await projection()).proposals.at(-1);
    await proposal(current.id).locator('[data-script-action="accept"]').click();
    await head(7);
    assert.equal((await projection()).history.at(-1).lines.hook, "Human hook v5 · القهوة أولاً");
    assert.equal((await projection()).history.at(-1).author, "Editor");
    const discussionCalls = calls.length;
    await proposal(hookProposal.id).locator('[data-script-action="discuss"]').click();
    await page.waitForFunction(
      (count) =>
        [...document.querySelectorAll("article[data-task] .turn-state")].filter(
          (node) => node.textContent === "Saved",
        ).length > count,
      discussionCalls,
    );
    assert.match(calls.at(-1), /Discuss the hook proposal[\s\S]*from Writer, based on revision 4/);
    assert.equal((await events()).findLast((event) => event.type === "completed").role, "Writer");
    await proposal(hookProposal.id).locator("summary").focus();
    await page.keyboard.press("Enter");
    assert.equal(await proposal(hookProposal.id).locator("details").getAttribute("open"), "");
    await page.locator("#scriptReason").fill("Retain the creator's hook after Writer discussion");
    await proposal(hookProposal.id).locator('[data-script-action="reject"]').click();
    await page.waitForFunction(
      (id) =>
        [...document.querySelectorAll("#scriptProposals section[data-proposal]")]
          .find((node) => node.dataset.proposal === id)
          .textContent.includes("rejected"),
      hookProposal.id,
    );
    assert.equal((await projection()).history.length, 7);
    await page.locator("#scriptBase").selectOption("4");
    await page
      .locator("#scriptReason")
      .fill("Restore the original bilingual pacing for comparison");
    await page.locator("#scriptRestore").click();
    await head(8);
    const restored = (await projection()).history.at(-1);
    assert.equal(restored.parent, 7);
    assert.equal(restored.restored, 4);
    assert.deepEqual(restored.lines, (await projection()).history[3].lines);
    assert.match(
      await page.locator("#scriptHistory").textContent(),
      /Editor[\s\S]*Editor separates the bilingual beats/,
    );
    assert.match(await page.locator("#scriptHistory").textContent(), /Restored revision 4/);
    await page.locator("#scriptApprove").click();
    await page.waitForFunction(() =>
      document.querySelector("#scriptState").textContent.includes("Creator approved"),
    );
    assert.deepEqual((await projection()).approved, [8]);
    let denySave = true;
    const failSave = async (route) => {
      if (denySave && route.request().postDataJSON()?.op === "script") {
        denySave = false;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ kind: "error", code: "unavailable" }),
        });
      } else await route.continue();
    };
    await page.route("**/api", failSave);
    await page.locator("#scriptSection").selectOption("ending");
    await page.locator("#scriptEnding").fill("Unsaved ending · نهاية\nEncore une ligne.");
    await page.locator("#scriptReason").fill("Keep the failed save visible");
    await page.locator("#scriptSave").click();
    await page.waitForFunction(() =>
      document.querySelector("#scriptNotice").textContent.includes("not saved"),
    );
    assert.match(await page.locator("#scriptState").innerText(), /Unsaved/);
    assert.equal(
      await page.locator("#scriptEnding").inputValue(),
      "Unsaved ending · نهاية\nEncore une ligne.",
    );
    assert.equal((await projection()).history.length, 8);
    await page.unroute("**/api", failSave);
    await page.locator("#scriptSave").click();
    await head(9);
    assert.match(await page.locator("#scriptState").innerText(), /not approved/);
    const opened = await app.execute({ op: "open" });
    assert.deepEqual(await app.execute({ op: "export", scope: opened.scope, revision: 9 }), {
      kind: "error",
      code: "denied",
    });
    const expectedExport = Object.values(restored.lines).join("\n");
    await page.locator("#scriptExportRevision").selectOption("8");
    await page.locator("#scriptExport").click();
    await page.waitForFunction(
      (expected) => document.querySelector("#scriptExportText").value === expected,
      expectedExport,
    );
    assert.equal(await page.locator("#scriptExportText").inputValue(), expectedExport);
    assert.doesNotMatch(expectedExport, /proposal|Source:|Reason:|Unsaved ending/);

    const unsaved = `${lines.body}\n${"Long mixed direction paragraph · مرحبا.\n".repeat(24)}`;
    await page.locator("#scriptBody").fill(unsaved);
    await page.locator("#scriptBody").evaluate((node) => {
      node.setSelectionRange(4, 12, "forward");
      node.scrollTop = 40;
    });
    await page.locator("#script").evaluate((node) => {
      node.scrollTop = Math.min(120, node.scrollHeight - node.clientHeight);
    });
    await page.locator("#feed").evaluate((node) => {
      node.scrollTop = 30;
    });
    const preserved = await page.evaluate(() => ({
      script: document.querySelector("#script").scrollTop,
      feed: document.querySelector("#feed").scrollTop,
      textarea: document.querySelector("#scriptBody").scrollTop,
      selection: [
        document.querySelector("#scriptBody").selectionStart,
        document.querySelector("#scriptBody").selectionEnd,
      ],
    }));
    assert(preserved.script > 0, "The script region has an independent scroll position");
    assert(preserved.feed > 0, "The room has an independent scroll position");
    await page.locator("#layout").click();
    await page.locator("#draftView").uncheck();
    assert.equal(await page.locator("#draft").isHidden(), true);
    await page.locator("#draftView").check();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#scriptBody").inputValue(), unsaved);
    assert.deepEqual(
      await page
        .locator("#scriptBody")
        .evaluate((node) => [node.selectionStart, node.selectionEnd]),
      preserved.selection,
    );
    assert.equal(
      await page.locator("#script").evaluate((node) => node.scrollTop),
      preserved.script,
    );
    assert.equal(await page.locator("#feed").evaluate((node) => node.scrollTop), preserved.feed);
    assert.equal(
      await page.locator("#scriptBody").evaluate((node) => node.scrollTop),
      preserved.textarea,
    );
    await page.locator("#script").evaluate((node) => {
      node.scrollTop += 40;
    });
    assert((await page.locator("#script").evaluate((node) => node.scrollTop)) > preserved.script);
    assert.equal(await page.locator("#feed").evaluate((node) => node.scrollTop), preserved.feed);
    await page.locator("#scriptDiff summary").focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#scriptDiff").getAttribute("open"), "");
    const timings = await page.evaluate(async () => {
      const input = [],
        inspector = [];
      const field = document.querySelector("#scriptBody"),
        diff = document.querySelector("#scriptDiff");
      for (let sample = 0; sample < 20; sample++) {
        let start = performance.now();
        field.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((done) => requestAnimationFrame(done));
        input.push(performance.now() - start);
        start = performance.now();
        diff.querySelector("summary").click();
        await new Promise((done) => requestAnimationFrame(done));
        inspector.push(performance.now() - start);
      }
      return { input, inspector };
    });
    const p95 = (samples) =>
      [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
    assert(p95(timings.input) < 100, `Input p95 ${p95(timings.input)} ms`);
    assert(p95(timings.inspector) < 150, `Diff p95 ${p95(timings.inspector)} ms`);
    await page.locator("#scriptBase").selectOption("9");
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#scriptLoad").click();
    await page.locator("#scriptBase").selectOption("4");
    await page.locator("#scriptLoad").click();
    assert.match(await page.locator("#scriptState").innerText(), /Loaded revision 4/);
    assert.equal(await page.locator("#scriptApprove").isDisabled(), true);
    await page.locator("#scriptBase").selectOption("9");
    await page.locator("#scriptLoad").click();
    await second.close();
    await page.close();
    await service.close();
    await app.close();
    app = await openApp(directory, undefined, provider);
    service = await listen(app);
    const recovered = await context.newPage();
    recovered.setDefaultTimeout(5000);
    await recovered.goto(service.origin);
    await recovered.getByLabel("Access code").fill(service.bootstrap);
    await recovered.getByRole("button", { name: "Open room", exact: true }).click();
    await recovered.locator("#workspace").waitFor({ state: "visible" });
    if (await recovered.locator("#draft").isHidden())
      await recovered.locator("#toggleDraft").click();
    await head(9, recovered);
    assert.equal(
      await recovered.locator("#scriptEnding").inputValue(),
      "Unsaved ending · نهاية\nEncore une ligne.",
    );
    assert.equal((await projection()).history[0].source, decisionSource);
    await recovered.locator("#scriptExportRevision").selectOption("8");
    await recovered.locator("#scriptExport").click();
    await recovered.waitForFunction(
      (expected) => document.querySelector("#scriptExportText").value === expected,
      expectedExport,
    );
    await mkdir(join(process.cwd(), "Vault/logs/browser08"), { recursive: true });
    await recovered.screenshot({ path: join(process.cwd(), "Vault/logs/browser08/desktop.png") });
    await recovered.setViewportSize({ width: 390, height: 844 });
    await recovered.locator("#draftTab").click();
    assert.equal(await recovered.locator("#scriptBody").inputValue(), restored.lines.body);
    assert.equal(
      await recovered.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    assert.equal(await recovered.locator("#scriptExportText").getAttribute("dir"), "auto");
    const panelTimings = await recovered.evaluate(async () => {
      const values = [];
      for (let sample = 0; sample < 20; sample++) {
        const start = performance.now();
        document.querySelector("#roomTab").click();
        document.querySelector("#draftTab").click();
        await new Promise((done) => requestAnimationFrame(done));
        values.push(performance.now() - start);
      }
      return values;
    });
    assert(p95(panelTimings) < 200, `Panel switch p95 ${p95(panelTimings)} ms`);
    const scrollFrames = await recovered.evaluate(async () => {
      const values = [],
        panel = document.querySelector("#script");
      let last = performance.now();
      for (let sample = 0; sample < 20; sample++) {
        panel.scrollTop += sample % 2 ? -8 : 8;
        await new Promise((done) => requestAnimationFrame(done));
        const now = performance.now();
        values.push(now - last);
        last = now;
      }
      return values;
    });
    await recovered.screenshot({ path: join(process.cwd(), "Vault/logs/browser08/mobile.png") });
    const backup = join(directory, "approved-recovery");
    assert.equal((await app.execute({ op: "backup", destination: backup })).kind, "backup");
    await recovered.close();
    await service.close();
    await app.close();
    app = await openApp(backup, undefined, provider);
    service = await listen(app);
    const image = await context.newPage();
    image.setDefaultTimeout(5000);
    await image.goto(service.origin);
    await image.getByLabel("Access code").fill(service.bootstrap);
    await image.getByRole("button", { name: "Open room", exact: true }).click();
    await image.locator("#workspace").waitFor({ state: "visible" });
    if (await image.locator("#draft").isHidden()) await image.locator("#toggleDraft").click();
    await head(9, image);
    assert.equal(await image.locator("#composer").isHidden(), true);
    for (const id of [
      "scriptCreate",
      "scriptSave",
      "scriptApprove",
      "scriptRestore",
      "scriptPropose",
      "scriptHook",
      "scriptBody",
      "scriptEnding",
    ])
      assert.equal(await image.locator(`#${id}`).isDisabled(), true, `Recovery image blocks ${id}`);
    assert.equal(
      await image.locator("#scriptExportRevision").isDisabled(),
      false,
      "Recovery image permits approved revision selection",
    );
    assert.equal(
      await image.locator("#scriptExport").isDisabled(),
      false,
      "Recovery image permits approved export",
    );
    await image.locator("#scriptExportRevision").selectOption("8");
    await image.locator("#scriptExport").click();
    await image.waitForFunction(
      (expected) => document.querySelector("#scriptExportText").value === expected,
      expectedExport,
    );
    assert.equal(await image.locator("#scriptExportRevision option[value='9']").count(), 0);
    const imageRoom = await app.execute({ op: "open" });
    assert.deepEqual(await app.execute({ op: "export", scope: imageRoom.scope, revision: 9 }), {
      kind: "error",
      code: "denied",
    });
    assert.deepEqual(
      await app.execute({
        op: "script",
        scope: imageRoom.scope,
        id: "image-mutation",
        expected: imageRoom.cursor,
        action: { kind: "approve", base: 9 },
      }),
      { kind: "error", code: "denied" },
    );
    const report = {
      passed:
        "08 direction-gated editor, section save with remaining dirty text, protected revision load, two-tab F3, attributed review, restore, failed save, preserved UI, restart and read-only recovery approved bilingual export",
      dispatches: calls.length,
      viewport: { desktop: [1280, 900], mobile: [390, 844] },
      samples: 20,
      workload:
        "Real headless Chromium, local service, completed offline scripted debate and nine provider dispatches; performance.now to next animation frame for input, diff and panel interactions.",
      timings: { ...timings, panel: panelTimings, scrollFrames },
      p95: {
        input: p95(timings.input),
        diff: p95(timings.inspector),
        panel: p95(panelTimings),
        scrollFrame: p95(scrollFrames),
      },
      changedLine:
        "The Writer proposed a new hook against revision 4. The creator saved a personal Arabic hook in revision 5. The stale Writer proposal could not replace it. The Editor body proposal needed fresh attribution against each later revision before acceptance.",
    };
    await mkdir(join(process.cwd(), "Vault/logs/browser08"), { recursive: true });
    await writeFile(
      join(process.cwd(), "Vault/logs/browser08/result.json"),
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report));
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
