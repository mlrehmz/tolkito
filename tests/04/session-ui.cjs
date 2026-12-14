const fs = require("node:fs"),
  { chromium } = require("playwright-core"),
  assert = require("node:assert/strict");
(async () => {
  const { openApp } = await import("../../dist/app/index.js"),
    { listen } = await import("../../dist/app/http.js"),
    { enterRoom } = await import("../../dist/app/desktop.js"),
    { sessions } = await import("../../dist/app/sessions.js");
  const dir = fs.mkdtempSync("/tmp/tolkito-sessions-");
  const opened = [];
  const manage = sessions(dir, async (id) => {
    opened.push(id);
  });
  const app = await openApp(dir, undefined, {
    model: "fixture",
    async *stream() {
      yield { type: "delta", sequence: 1, text: "## A short sce" };
      await new Promise((resolve) => setTimeout(resolve, 340));
      yield {
        type: "delta",
        sequence: 2,
        text: "ne\n\n**Writer** opens the door. @Critic, thoughts?",
      };
      yield { type: "done", tokens: 10 };
    },
  });
  const service = await listen(app, (input) => manage("home", input)),
    b = await chromium.launch();
  try {
    const c = await b.newContext({ viewport: { width: 1366, height: 768 }, colorScheme: "light" });
    await enterRoom(c, service);
    const p = await c.newPage();
    p.setDefaultTimeout(5000);
    await p.goto(service.origin);
    await p.click("#sessionTitle");
    await p.fill('[placeholder="Session title"]', "The last train");
    await p.getByText("Rename", { exact: true }).click();
    await p.waitForFunction(() => document.title.includes("last train"));
    await p.click("#newSession");
    await p.fill('[placeholder="Session title"]', "Second draft");
    await p.getByText("Create", { exact: true }).click();
    await p.locator("#sessions button").nth(1).waitFor();
    assert.equal(opened.length, 1);
    await p.fill("#direction", "@Writer Write the opening.");
    await p.waitForSelector(".mirror mark");
    await p.evaluate(() => {
      window.fragments = [];
      new MutationObserver(() => {
        const text = document.querySelector("article[data-task] .speech")?.textContent;
        if (text) window.fragments.push(text.trim());
      }).observe(document.querySelector("#feed"), { subtree: true, childList: true });
    });
    await p.click("#send");
    await p.waitForSelector(".creator mark");
    await p.waitForSelector("#files button[data-writing=false]");
    await p.waitForSelector("[data-task] .speech mark");
    const fragments = await p.evaluate(() => window.fragments);
    assert(!fragments.includes("A short sce"), "split word must wait for the second batch");
    await p.fill("#direction", "@Critic What would you change?");
    if (process.env.SESSION_SCREENSHOT)
      await p.screenshot({ path: process.env.SESSION_SCREENSHOT });
    await p.click("#files button");
    await p.waitForSelector(".file-preview strong");
    const download = p.waitForEvent("download");
    await p.getByText("Download .md").click();
    const artifact = await download;
    assert.match(fs.readFileSync(await artifact.path(), "utf8"), /\*\*Writer\*\*/);
    await p.keyboard.press("Escape");
    await p.fill("#direction", "");
    await p.reload();
    await p.waitForSelector("#files button");
    assert.match(await p.title(), /last train/);
    console.log(
      "Session creation, rename, mentions, file preview, Markdown download and replay passed",
    );
  } finally {
    await b.close();
    await service.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
