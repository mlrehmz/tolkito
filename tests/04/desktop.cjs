const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");
(async () => {
  const { listen } = await import("../../dist/app/http.js");
  const { enterRoom } = await import("../../dist/app/desktop.js");
  const service = await listen({ execute: async () => ({ kind: "error", code: "invalid" }) });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const stranger = await browser.newContext();
    const session = async (c) =>
      (
        await c.request.post(service.origin + "/session", { headers: { origin: service.origin } })
      ).status();
    assert.equal(await session(context), 403);
    await enterRoom(context, service);
    assert.equal(await session(context), 200);
    assert.equal(await session(stranger), 403);
    await assert.rejects(enterRoom(stranger, service));
    service.revoke();
    assert.equal(await session(context), 403);
  } finally {
    await browser.close();
    await service.close();
  }
})();

// Optional workstation smoke verifies the actual non-TTY desktop window and session exchange.
if (process.env.TOLKITO_HEADFUL === "1")
  (async () => {
    const { mkdtemp, rm } = require("node:fs/promises"),
      { tmpdir } = require("node:os"),
      { join } = require("node:path");
    const { openApp } = await import("../../dist/app/index.js"),
      { listen } = await import("../../dist/app/http.js"),
      { openDesktop } = await import("../../dist/app/desktop.js");
    const dir = await mkdtemp(join(tmpdir(), "tolkito-owner-window-"));
    let ready;
    const opened = new Promise((resolve) => {
      ready = resolve;
    });
    const app = await openApp(dir, (entry) => {
      if (entry.operation === "feed") ready();
    });
    const service = await listen(app);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const window = openDesktop(service, controller.signal);
      await Promise.race([
        opened,
        window.then(() => assert.fail("Desktop closed before authenticated feed")),
      ]);
      controller.abort();
      await window;
      console.log(
        "Owner desktop opened, authenticated and closed without a terminal or access-code entry",
      );
    } finally {
      clearTimeout(timeout);
      controller.abort();
      await service.close();
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
