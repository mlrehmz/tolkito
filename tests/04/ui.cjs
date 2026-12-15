const assert = require("node:assert/strict");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { performance } = require("node:perf_hooks");
const { chromium } = require("playwright-core");

const metrics = {
  viewport: { width: 1280, height: 900 },
  workload: "controlled loopback endpoint; one Writer",
  inputFeedback: [],
  stopFeedback: [],
  providerTermination: [],
  firstVisible: [],
  roomSwitch: [],
  inspector: [],
  scrollFrames: [],
};
const until = async (check) => {
  const deadline = performance.now() + 10000;
  while (!(await check())) {
    if (performance.now() > deadline)
      throw new Error("Public state did not reach expected condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const { localProvider } = await import("../../dist/inference/index.js");
  const browser = await chromium.launch();
  const resources = [];
  const failures = [];
  const context = await browser.newContext({ viewport: metrics.viewport });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
      failures.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });
  const fixture = async (provider) => {
    const dir = await mkdtemp(join(tmpdir(), "tolkito-ui-"));
    const app = await openApp(dir, undefined, provider);
    const service = await listen(app);
    resources.push(async () => {
      await service.close();
      await app.close();
      await rm(dir, { force: true, recursive: true });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.querySelector("#send").disabled);
    return { app, service, page };
  };
  try {
    // The offline/manual path needs no selected model and keeps markup inert.
    const { page, app } = await fixture();
    assert.equal(await page.locator("#tabs").isHidden(), true);
    assert.ok(
      (await page.locator("#room").boundingBox()).y < 250,
      "Conversation uses the viewport below the application bar",
    );
    assert.equal(await page.locator("#mode").inputValue(), "send");
    assert.equal(await page.locator('#mode option[value="send"]').isDisabled(), false);
    const room = await app.execute({ op: "open" });
    assert.equal(room.kind, "room");
    await page.locator("#messageOptions summary").click();
    await page.locator("#mode").selectOption("post");
    await page.locator("#messageOptions summary").click();
    const inert = '<img src="https://forbidden.invalid/x" onerror="alert(1)"> مرحبا بالعالم';
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(inert);
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      (text) => document.querySelector("#feed").textContent.includes(text),
      inert,
    );
    assert.equal(await page.locator("#feed img").count(), 0);
    await page.waitForFunction(() => !document.querySelector("#send").disabled);
    assert.match(await page.locator("#notice").textContent(), /Note saved.*no agent/i);
    assert.equal(await page.locator("#direction").inputValue(), "");
    assert.equal((await app.execute({ op: "read", scope: room.scope })).messages[0].text, inert);
    const secrets = await page.evaluate(() => [
      document.cookie,
      localStorage.length,
      sessionStorage.length,
    ]);
    assert.deepEqual(secrets, ["", 0, 0]);
    for (let sample = 0; sample < 20; sample++) {
      metrics.inputFeedback.push(
        await page.evaluate(
          () =>
            new Promise((resolve) => {
              const input = document.querySelector("#direction"),
                start = performance.now();
              input.value = "Reading draft";
              input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "t" }));
              requestAnimationFrame(() => resolve(performance.now() - start));
            }),
        ),
      );
    }
    await page.locator("#direction").fill("Keep this draft through reconnect");
    await context.setOffline(true);
    await page.waitForFunction(() =>
      document.querySelector("#notice").textContent.startsWith("Offline"),
    );
    assert.equal(await page.locator("#send").isDisabled(), true);
    const state = await app.execute({ op: "open" });
    await app.execute({
      op: "post",
      scope: room.scope,
      id: "while-offline",
      expected: state.cursor,
      text: "Saved while the browser was away.",
    });
    await context.setOffline(false);
    await page.waitForFunction(() =>
      document.querySelector("#feed").textContent.includes("Saved while the browser was away."),
    );
    assert.equal(
      await page.locator("#direction").inputValue(),
      "Keep this draft through reconnect",
    );
    assert.equal(await page.locator("article.creator").count(), 2);
    await page.reload();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelectorAll("article.creator").length === 2);
    assert.equal(await page.locator("#access").isHidden(), true);

    // Persisted history, scroll position and scoped replay agree across clients.
    let head = (await app.execute({ op: "open" })).cursor;
    for (let i = 0; i < 36; i++) {
      const receipt = await app.execute({
        op: "post",
        scope: room.scope,
        id: `history-${i}`,
        expected: head,
        text: `Note ${i}. ${"A quiet room with a long line to read. ".repeat(5)}`,
      });
      assert.equal(receipt.kind, "receipt");
      head = receipt.cursor;
    }
    await page.waitForFunction(() => document.querySelectorAll("article.creator").length === 38);
    await page.locator("#feed").evaluate((node) => {
      node.scrollTop = 30;
    });
    const scroll = await page.locator("#feed").evaluate((node) => node.scrollTop);
    await app.execute({
      op: "post",
      scope: room.scope,
      id: "new-message",
      expected: head,
      text: "A new message below your reading position.",
    });
    await page.locator("#latest").waitFor({ state: "visible" });
    assert.equal(await page.locator("#feed").evaluate((node) => node.scrollTop), scroll);
    await page.locator("#latest").click();
    assert.equal(
      await page
        .locator("#feed")
        .evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight < 3),
      true,
    );
    const saved = await app.execute({ op: "read", scope: room.scope, limit: 100 });
    const shown = await page.locator("article.creator .speech").allTextContents();
    assert.deepEqual(
      shown,
      saved.messages.map((entry) => entry.text),
    );
    metrics.scrollFrames.push(
      ...(await page.locator("#feed").evaluate(
        (node) =>
          new Promise((resolve) => {
            const values = [];
            let last = performance.now();
            function frame(now) {
              values.push(now - last);
              last = now;
              node.scrollTop -= 10;
              if (values.length < 30) requestAnimationFrame(frame);
              else resolve(values);
            }
            requestAnimationFrame(frame);
          }),
      )),
    );

    // Reading controls, keyboard resizing, themes, narrow tabs and directionality.
    await page.locator("#toggleDraft").click();
    const initialWidth = (await page.locator("#room").boundingBox()).width;
    await page.locator("#split").focus();
    await page.keyboard.press("ArrowLeft");
    assert.ok((await page.locator("#room").boundingBox()).width < initialWidth);
    for (let sample = 0; sample < 20; sample++) {
      metrics.inspector.push(
        await page.evaluate(
          () =>
            new Promise((resolve) => {
              const start = performance.now();
              document.querySelector("#layout").click();
              requestAnimationFrame(() => resolve(performance.now() - start));
            }),
        ),
      );
      await page.keyboard.press("Escape");
    }
    await page.locator("#layout").click();
    await page.locator("#theme").selectOption("dark");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    await page.locator("#theme").selectOption("light");
    await page.locator("#size").fill("135");
    await page.locator("#face").selectOption("Georgia, serif");
    await page.locator("#alpha").fill("80");
    assert.ok(
      await page
        .locator("#feed .speech")
        .first()
        .evaluate(
          (node) => Math.abs(parseFloat(getComputedStyle(node).fontSize) - 14 * 1.35) < 0.01,
        ),
    );
    await page.locator("#draftView").uncheck();
    assert.equal(await page.locator("#draft").isHidden(), true);
    assert.equal(await page.locator("#roomView").isDisabled(), true);
    await page.locator("#restore").click();
    await page.locator("#draftView").check();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#draftTab").waitFor({ state: "visible" });
    for (let sample = 0; sample < 20; sample++) {
      metrics.roomSwitch.push(
        await page.evaluate(
          () =>
            new Promise((resolve) => {
              const start = performance.now();
              document.querySelector("#draftTab").click();
              requestAnimationFrame(() => {
                document.querySelector("#roomTab").click();
                resolve(performance.now() - start);
              });
            }),
        ),
      );
    }
    await page.locator("#draftTab").click();
    assert.equal(await page.locator("#draft").isVisible(), true);
    assert.equal(await page.locator("#room").isHidden(), true);
    await page.locator("#roomTab").click();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches),
      true,
    );
    const arabic = await page
      .locator("#feed .speech")
      .first()
      .evaluate((node) => ({ direction: node.dir, text: node.textContent }));
    assert.equal(arabic.direction, "auto");
    assert.ok(arabic.text.includes("مرحبا"));
    await page.close();

    // Real built application uses the real adapter, with a separate scripted HTTP endpoint.
    const flights = [];
    const endpoint = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const parsed = JSON.parse(body);
      assert.equal(request.url, "/v1/chat/completions");
      assert.equal(parsed.model, "ui-fixture");
      response.writeHead(200, { "content-type": "text/event-stream" });
      const emit = (data) => response.write(`data: ${JSON.stringify(data)}\n\n`);
      const flight = {
        response,
        emit,
        closed: false,
        finish() {
          emit({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { total_tokens: 12 } });
          response.end("data: [DONE]\n\n");
        },
      };
      flights.push(flight);
      response.on("close", () => {
        flight.closed = true;
      });
      emit({ choices: [{ delta: { content: "The bus stopped." }, finish_reason: null }] });
    });
    await new Promise((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    resources.push(async () => {
      endpoint.closeAllConnections();
      await new Promise((resolve) => endpoint.close(resolve));
    });
    const streamed = await fixture(
      localProvider(`http://127.0.0.1:${endpoint.address().port}`, "ui-fixture"),
    );
    const streamPage = streamed.page;
    await streamPage.evaluate(() => {
      window.uiTimes = { first: 0, stop: 0, input: 0 };
      document.querySelector("#direction").addEventListener("keydown", (event) => {
        if (event.key === "Enter") window.uiTimes.input = performance.now();
      });
      document.addEventListener(
        "click",
        (event) => {
          if (event.target.closest("button")?.textContent === "Resume")
            window.uiTimes.input = performance.now();
        },
        true,
      );
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "Escape") window.uiTimes.stopStart = performance.now();
        },
        true,
      );
      new MutationObserver(() => {
        if (
          document.querySelector("#output").textContent === "The bus stopped." &&
          document.querySelector("#outputState").textContent.includes("Generating") &&
          !window.uiTimes.first
        )
          window.uiTimes.first = performance.now() - window.uiTimes.input;
        if (
          document.querySelector("#notice").textContent.startsWith("Stop requested") &&
          !window.uiTimes.stop
        )
          window.uiTimes.stop = performance.now() - window.uiTimes.stopStart;
      }).observe(document.querySelector("#workspace"), {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    for (let sample = 0; sample < 10; sample++) {
      if (sample === 0) {
        await streamPage.locator("#direction").fill("Write the ending.");
        await streamPage.keyboard.press("Enter");
      } else {
        streamPage.once("dialog", (dialog) => dialog.accept());
        await streamPage.getByRole("button", { name: "Resolve uncertainty…" }).click();
        await streamPage
          .getByRole("button", { name: "Resume", exact: true })
          .waitFor({ state: "visible" });
        await streamPage.evaluate(() => {
          window.uiTimes = { first: 0, stop: 0, input: performance.now() };
        });
        await streamPage.getByRole("button", { name: "Resume", exact: true }).click();
      }
      await streamPage.waitForFunction(
        () =>
          document.querySelector("#output").textContent === "The bus stopped." &&
          document.querySelector("#outputState").textContent.includes("Generating"),
      );
      assert.equal(flights.length, sample + 1);
      if (sample === 0) {
        if (process.env.UI_SCREENSHOT)
          await streamPage.screenshot({ path: process.env.UI_SCREENSHOT });
        await streamPage.locator("#room .panel-menu summary").click();
        await streamPage.getByRole("button", { name: "Pause queue", exact: true }).click();
        await streamPage.getByRole("button", { name: "Resume queue", exact: true }).click();
        await streamPage.getByRole("button", { name: "Pause queue", exact: true }).waitFor();
        await streamPage.locator("#room .panel-menu summary").click();
        const current = await streamed.app.execute({ op: "open" });
        const queued = await streamed.app.execute({
          op: "send",
          scope: current.scope,
          id: "unrelated-queued",
          expected: current.cursor,
          text: "A separate queued turn.",
        });
        await streamPage
          .locator(`[data-task="${queued.event}"] .turn-state`)
          .filter({ hasText: "Queued" })
          .waitFor({ state: "visible" });
        assert.equal(
          await streamPage.locator("#output").textContent(),
          "The bus stopped.",
          "Queued task does not displace active output",
        );
        await streamPage
          .locator(`[data-task="${queued.event}"]`)
          .getByRole("button", { name: "Pause", exact: true })
          .click();
        await streamPage
          .locator(`[data-task="${queued.event}"]`)
          .getByRole("button", { name: "Resume", exact: true })
          .waitFor({ state: "visible" });
        await streamPage
          .locator(`[data-task="${queued.event}"]`)
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await streamPage
          .locator(`[data-task="${queued.event}"] .turn-state`)
          .filter({ hasText: "Cancelled" })
          .waitFor({ state: "visible" });
      }

      const stopStarted = performance.now();
      await streamPage.keyboard.press("Escape");
      await streamPage.waitForFunction(() =>
        document.querySelector("#notice").textContent.includes("provider stop unconfirmed"),
      );
      assert.equal(
        await streamPage
          .getByText("Check that the previous request stopped before continuing.")
          .count(),
        1,
      );
      await until(() => flights[sample].closed);
      metrics.providerTermination.push({
        elapsed: performance.now() - stopStarted,
        confirmed: false,
        observation: "client HTTP stream closed; provider termination remains unconfirmed",
      });
      const times = await streamPage.evaluate(() => window.uiTimes);
      metrics.firstVisible.push(times.first);
      metrics.stopFeedback.push(times.stop);
      assert.ok(times.stop > 0 && times.stop < 100, `Stop feedback ${times.stop}ms`);
      assert.equal(await streamPage.locator("#output").textContent(), "The bus stopped.");
      assert.equal(await streamPage.locator("#stop").isDisabled(), true);
      assert.equal(
        await streamPage.getByRole("button", { name: "Resolve uncertainty…" }).count(),
        1,
      );
    }
    const durable = await streamed.app.execute({
      op: "feed",
      scope: (await streamed.app.execute({ op: "open" })).scope,
      after: 0,
    });
    assert.equal(
      durable.events
        .filter((event) => event.type === "batch")
        .map((event) => event.text)
        .join(""),
      (await streamPage.locator("article:not(.creator) .speech").allTextContents()).join(""),
    );
    await streamPage.reload();
    await streamPage
      .getByRole("button", { name: "Resolve uncertainty…" })
      .waitFor({ state: "visible" });
    assert.equal(flights.length, 10, "Reload cannot restart inherited/uncertain work");
    assert.equal(
      await streamPage
        .locator("article:not(.creator) .speech")
        .filter({ hasText: "The bus stopped." })
        .count(),
      10,
      "Each attempt retains its own partial text",
    );
    assert.equal(await streamPage.locator("#output").textContent(), "The bus stopped.");
    streamPage.once("dialog", (dialog) => dialog.accept());
    await streamPage.getByRole("button", { name: "Resolve uncertainty…" }).click();
    await streamPage.getByRole("button", { name: "Resume", exact: true }).click();
    await until(() => flights.length === 11);
    flights[10].finish();
    await streamPage.waitForFunction(
      () => document.querySelector("#outputState").textContent === "Saved",
    );
    assert.equal(await streamPage.locator("#stop").isDisabled(), true);
    assert.equal(await streamPage.locator("#output").textContent(), "The bus stopped.");
    await streamPage.setViewportSize({ width: 1366, height: 768 });
    await streamPage.evaluate(() => {
      window.framesSeen = [];
      new MutationObserver(() => {
        const line = [...document.querySelectorAll("[data-task] .speech")].at(-1);
        if (line) window.framesSeen.push(line.textContent.trim());
      }).observe(document.querySelector("#feed"), { childList: true, subtree: true });
    });
    await streamPage.fill("#direction", "Write a short script.");
    await streamPage.keyboard.press("Enter");
    await until(() => flights.length === 12);
    const last = streamPage.locator("[data-task] .speech").last();
    await streamPage.waitForFunction(
      () => document.querySelector("#output").textContent === "The bus stopped.",
    );
    await streamPage.waitForFunction(() => window.framesSeen.includes("The bus stopped."));
    const seen = await streamPage.evaluate(() => window.framesSeen);

    assert(
      seen.includes("The") && seen.includes("The bus"),
      "One provider batch reveals successive words",
    );
    const content =
      "\n\n## Base Version\n\n**A story**\n*Short*\n\n---\n\n> **[VO]** One more stop.\n> مرحبًا\n\n- One\n- Two\n\n`code` ![bad](https://example.invalid/pixel) [bad](javascript:alert(1)) <img src=x onerror=alert(1)>";
    flights[11].emit({ choices: [{ delta: { content }, finish_reason: null }] });
    flights[11].finish();
    await last.locator("code").waitFor();
    await streamPage.waitForFunction(
      () => document.querySelector("#outputState").textContent === "Saved",
    );
    const checkReply = async () => {
      assert.equal(await last.locator("h2").innerText(), "Base Version");
      assert.equal(await last.locator("blockquote strong").innerText(), "[VO]");
      assert.equal(await last.locator("em").innerText(), "Short");
      assert.equal(await last.locator("hr").count(), 1);
      assert.equal(await last.locator("li").count(), 2);
      assert.equal(await last.locator("img, a, script").count(), 0);
      assert.equal(await streamPage.locator("#output h2").count(), 1);
    };
    await checkReply();
    await last.scrollIntoViewIfNeeded();
    if (process.env.MARKDOWN_SCREENSHOT)
      await streamPage.screenshot({ path: process.env.MARKDOWN_SCREENSHOT });
    await streamPage.reload();
    await last.locator("code").waitFor();
    await checkReply();
    await streamPage.close();
    assert.deepEqual(failures, [], "Browser requested no non-loopback traffic");
    const metricsDir = await mkdtemp(join(tmpdir(), "tolkito-ui-metrics-"));
    const metricsPath = join(metricsDir, "04-ui.json");
    await writeFile(metricsPath, JSON.stringify(metrics, null, 2));
    const p95 = (values) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
    assert.ok(p95(metrics.inputFeedback) < 100, "Input feedback p95 below 100ms");
    assert.ok(p95(metrics.inspector) < 150, "Loaded preferences p95 below 150ms");
    assert.ok(p95(metrics.roomSwitch) < 200, "Loaded panel switch p95 below 200ms");
    console.log(
      JSON.stringify({
        passed:
          "04.5 bootstrap, manual, offline/reconnect/reload, history parity, scroll, layout, themes, bidi, controlled streaming and uncertain stop",
        samples: Object.fromEntries(
          Object.entries(metrics)
            .filter(([, value]) => Array.isArray(value))
            .map(([key, value]) => [key, value.length]),
        ),
        p95: {
          inputFeedback: p95(metrics.inputFeedback),
          inspector: p95(metrics.inspector),
          roomSwitch: p95(metrics.roomSwitch),
          stopFeedback: p95(metrics.stopFeedback),
          firstVisible: p95(metrics.firstVisible),
          scrollFrame: p95(metrics.scrollFrames),
        },
        metrics: metricsPath,
      }),
    );
  } finally {
    await context.close();
    await browser.close();
    for (const close of resources.reverse()) await close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
