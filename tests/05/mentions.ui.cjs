const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright-core");

// A scripted local provider exercises mentions without live or paid inference.
(async () => {
  const { openApp } = await import("../../dist/app/index.js");
  const { listen } = await import("../../dist/app/http.js");
  const directory = await mkdtemp(join(tmpdir(), "tolkito-mentions-ui-"));
  const addressed = [];
  const app = await openApp(directory, undefined, {
    model: "scripted-local",
    async *stream({ text }) {
      addressed.push(text);
      yield { type: "delta", text: "A useful response.", sequence: 1 };
      yield {
        type: "done",
        tokens: 8,
        ...(text.includes("Meadowbox") && !text.includes("Quoted output")
          ? { truncated: true }
          : {}),
      };
    },
  });
  const service = await listen(app);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(8000);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === service.origin ? route.continue() : route.abort(),
    );
    // A minimal native fixture keeps lexical, caret and keyboard regressions
    // independent of the room's visual layout and request lifecycle.
    await page.route("**/mentions-fixture", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<style>.mention-popup { position: fixed; left: 420px; top: 40px; }</style><select id="conversation"><option value="">Shared room</option><option>Writer</option><option>Critic</option></select>
        <form id="composer"><textarea id="direction" aria-describedby="hint"></textarea><span id="hint">Draft</span><button id="send">Send</button></form>
        <button id="reply" hidden>Clear reply</button><section id="feed"><article data-roles="Critic"><button id="fixtureReply">Reply</button></article></section>
        <script type="module">
          import { agentMentions } from '/mentions.js';
          window.replyTarget = undefined;
          document.querySelector('#fixtureReply').onclick = () => { window.replyTarget = 'critic-turn'; document.querySelector('#reply').hidden = false; };
          document.querySelector('#reply').onclick = () => { window.replyTarget = undefined; document.querySelector('#reply').hidden = true; };
          window.mentions = agentMentions(document.querySelector('#direction'), { replyTo: () => window.replyTarget });
        </script>`,
      }),
    );
    await page.goto(`${service.origin}/mentions-fixture`);
    await page.waitForFunction(() => !!window.mentions);
    const input = page.locator("#direction");
    const listbox = page.getByRole("listbox", { name: "Available agents" });
    const recipients = page.getByRole("list", { name: "Addressed agents" });
    await input.fill("Please ask @");
    await listbox.waitFor({ state: "visible" });
    assert.equal(await listbox.getByRole("option").count(), 5);
    assert.match(await listbox.innerText(), /Critic[\s\S]*Tests audience effect/);
    assert.match(await input.getAttribute("aria-describedby"), /^hint mention-status-/);
    await input.press("ArrowUp");
    assert.match(await listbox.getByRole("option", { selected: true }).innerText(), /Editor/);
    await input.press("ArrowDown");
    assert.match(await listbox.getByRole("option", { selected: true }).innerText(), /Writer/);
    await input.press("Escape");
    assert.equal(await listbox.isVisible(), false);
    assert.equal(await input.inputValue(), "Please ask @");

    await input.fill("Please ask @cr");
    assert.equal(await listbox.getByRole("option").count(), 1);
    assert.equal(
      await input.getAttribute("aria-invalid"),
      null,
      "a partial mention stays valid while choosing",
    );
    assert.doesNotMatch(await page.locator(".mention-status").innerText(), /Unknown agent/);
    await input.press("ArrowDown");
    assert.equal(await listbox.getByRole("option").getAttribute("aria-selected"), "true");
    await input.press("Enter");
    assert.equal(await input.inputValue(), "Please ask @Critic ");
    assert.equal(await listbox.isVisible(), false);
    assert.deepEqual(await page.evaluate(() => window.mentions.recipients()), ["Critic"]);

    // Matching also searches the displayed description and identity.
    await input.fill("@continuity");
    assert.equal(await listbox.getByRole("option").count(), 1);
    await listbox.getByRole("option").click();
    assert.equal(await input.inputValue(), "@Editor ");
    await input.fill("@agent-interviewer");
    await input.press("ArrowUp");
    await input.press("Tab");
    assert.equal(await input.inputValue(), "@Interviewer ");

    // Replace the whole token around the caret, preserving following punctuation.
    await input.fill("Ask (@crOops), then continue.");
    await input.evaluate((node) => {
      node.setSelectionRange(8, 8);
      node.dispatchEvent(new Event("select"));
    });
    await listbox.getByRole("option", { name: /Critic/ }).click();
    assert.equal(await input.inputValue(), "Ask (@Critic), then continue.");
    assert.equal(await input.evaluate((node) => node.selectionStart), 12);
    await input.evaluate((node) => {
      node.setSelectionRange(5, 12);
      node.dispatchEvent(new Event("select"));
    });
    assert.equal(
      await listbox.isVisible(),
      false,
      "native text selections must not offer replacements",
    );
    await input.press("Shift+ArrowRight");
    assert.notEqual(
      await input.evaluate((node) => node.selectionStart),
      await input.evaluate((node) => node.selectionEnd),
    );

    await input.fill("“@writer”, @CRITIC; (@Writer)! mail user@Editor and @Director.");
    assert.deepEqual(await page.evaluate(() => window.mentions.recipients()), [
      "Writer",
      "Critic",
      "Director",
    ]);
    assert.equal(await recipients.locator("li").count(), 3, "recipient chips are deduplicated");
    await page.getByRole("button", { name: "Remove Writer", exact: true }).click();
    assert.equal(await input.inputValue(), "“”, @CRITIC; ()! mail user@Editor and @Director.");
    assert.deepEqual(await page.evaluate(() => window.mentions.recipients()), [
      "Critic",
      "Director",
    ]);

    await input.fill("A <img src=x onerror=alert(1)> @Missing");
    assert.match(await page.evaluate(() => window.mentions.validation()), /Unknown agent @Missing/);
    assert.equal(await page.locator("img").count(), 0);
    assert.equal(await listbox.isVisible(), true);
    assert.match(await listbox.innerText(), /No agents match @Missing/);
    await input.press("Escape");
    assert.equal(await listbox.isVisible(), false);
    assert.equal(await input.inputValue(), "A <img src=x onerror=alert(1)> @Missing");
    await input.fill("@Writer-extra");
    assert.match(
      await page.evaluate(() => window.mentions.validation()),
      /Unknown agent @Writer-extra/,
    );
    await input.fill("@");
    assert.match(await page.evaluate(() => window.mentions.validation()), /Choose a listed agent/);
    await input.press("Shift+Enter");
    assert.equal(await input.inputValue(), "@\n", "Shift+Enter retains native multiline editing");

    await input.fill("@Critic?");
    await page.locator("#conversation").selectOption("Writer");
    assert.match(await page.evaluate(() => window.mentions.validation()), /Switch to Shared room/);
    await page.locator("#conversation").selectOption("");
    assert.equal(await page.evaluate(() => window.mentions.validation()), undefined);
    await page.locator("#fixtureReply").click();
    await input.fill("@Writer");
    assert.match(
      await page.evaluate(() => window.mentions.validation()),
      /Clear reply before addressing Writer/,
    );
    await page.locator("#reply").click();
    assert.equal(await page.evaluate(() => window.mentions.validation()), undefined);
    await input.fill("");
    await page.evaluate(() => window.mentions.reset());
    assert.deepEqual(await page.evaluate(() => window.mentions.recipients()), []);
    assert.equal(await recipients.isVisible(), false);

    // The real room must bind the module and route the same untouched text.
    await page.goto(service.origin);
    await page.getByLabel("Access code").fill(service.bootstrap);
    await page.getByRole("button", { name: "Open room", exact: true }).click();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await input.fill("Please ask @cr");
    await listbox.waitFor({ state: "visible" });
    await input.press("ArrowDown");
    await input.press("Enter");
    assert.equal(await input.inputValue(), "Please ask @Critic ");
    assert.match(await recipients.innerText(), /Critic/);

    await page.locator("#conversation").selectOption("Writer");
    await input.fill("Please ask @Critic");
    await page.locator("#send").click();
    await page.locator("#notice").filter({ hasText: "Switch to Shared room" }).waitFor();
    assert.equal(addressed.length, 0, "a mention mismatch must not reach an agent");
    await page.locator("#conversation").selectOption("");
    await input.fill("Please ask @Unknown");
    await page.locator("#send").click();
    await page
      .locator("#notice")
      .filter({ hasText: /Unknown agent/ })
      .waitFor();
    assert.equal(addressed.length, 0, "unknown mentions must be blocked");

    const requests = [];
    page.on("request", (request) => {
      if (request.url() === `${service.origin}/api` && request.postDataJSON()?.op === "send")
        requests.push(request.postDataJSON());
    });
    await input.fill("@Interviewer Write a social ad for a team planning app.");
    await page.locator("#send").click();
    await page.locator("article[data-task] .turn-state").filter({ hasText: "Saved" }).waitFor();
    assert.equal(addressed.length, 1);
    assert.deepEqual(requests[0].recipients, ["Interviewer"]);
    assert.equal(requests[0].text, "@Interviewer Write a social ad for a team planning app.");
    assert.match(await page.locator("article[data-task] b").innerText(), /Interviewer/);
    assert.equal(
      await recipients.isVisible(),
      false,
      "acknowledged drafts clear their recipient chips",
    );
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    assert.equal(await page.locator("#recipientLabel").innerText(), "Replying to Interviewer");
    assert.equal(await input.getAttribute("placeholder"), "Reply to Interviewer…");
    await input.fill("Please reconsider @Writer");
    await page.locator("#send").click();
    await page
      .locator("#notice")
      .filter({ hasText: "Clear reply before addressing Writer" })
      .waitFor();
    assert.equal(addressed.length, 1, "a reply cannot be redirected to a different role");
    await page.locator("#reply").click();
    await page.locator("#send").click();
    await page.waitForFunction(
      () => document.querySelectorAll("article[data-task] .turn-state").length === 2,
    );
    await page
      .locator("article[data-task] .turn-state")
      .last()
      .filter({ hasText: "Saved" })
      .waitFor();
    assert.deepEqual(requests[1].recipients, ["Writer"]);
    assert.equal(addressed.length, 2);
    await page
      .locator("article[data-task]")
      .first()
      .getByRole("button", { name: "Reply", exact: true })
      .click();
    await input.fill("Work on that with the team.");
    await page.locator("#send").click();
    await page
      .locator("article[data-task]")
      .nth(2)
      .locator(".turn-state")
      .filter({ hasText: "Saved" })
      .waitFor();
    assert.ok(requests[2].replyTo);
    assert.equal(requests[2].recipients, undefined);
    assert.match(
      await page.locator("article[data-task]").nth(2).locator("b").innerText(),
      /Interviewer/,
    );
    assert.match(addressed.at(-1), /social ad for a team planning app/);
    await page
      .locator("article[data-task]")
      .nth(2)
      .getByRole("button", { name: "Plan team discussion" })
      .click();
    await page.getByRole("region", { name: "Brief & plan" }).waitFor({ state: "visible" });
    assert.equal(
      await page.locator("#briefIntent").inputValue(),
      "Write a social ad for a team planning app.",
    );
    assert.equal(
      await page.locator("#briefIntent").evaluate((input) => input === document.activeElement),
      true,
    );
    await page.locator('[data-close-context="directionBody"]').click();
    await input.fill("@Interviewer Write a Meadowbox ad.");
    await page.locator("#send").click();
    await page
      .getByText("Output limit reached · partial reply saved", { exact: true })
      .first()
      .waitFor();
    assert.equal(await page.locator("#recipientLabel").innerText(), "To Interviewer");
    await page.getByRole("button", { name: "Continue reply" }).click();
    assert.equal(await input.inputValue(), "Continue");
    await page.locator("#send").click();
    await page
      .locator("article[data-task]")
      .nth(4)
      .locator(".turn-state")
      .filter({ hasText: "Saved" })
      .waitFor();
    assert.match(addressed.at(-1), /Original creator request.*Meadowbox/s);
    assert.match(addressed.at(-1), /Quoted output from Interviewer/);
    await input.fill("@Director any updates?");
    await page.locator("#send").click();
    await page.locator("article.workspace-status").last().waitFor();
    await input.fill("ok");
    assert.equal(await page.locator("#recipientLabel").innerText(), "To Director");
    await page.locator("#send").click();
    await page.waitForFunction(
      () => document.querySelectorAll("article.workspace-status").length === 2,
    );
    assert.deepEqual(requests.at(-1).recipients, ["Director"]);
    assert.equal(addressed.length, 5);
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
