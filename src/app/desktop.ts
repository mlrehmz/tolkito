import { type BrowserContext, chromium } from "playwright-core";
import type { LocalTransport } from "./http.ts";

/** Exchange the same single-use proof as the manual form, outside the page. */
export async function enterRoom(context: BrowserContext, service: LocalTransport) {
  const response = await context.request.post(`${service.origin}/bootstrap`, {
    headers: { origin: service.origin, "content-type": "application/json" },
    data: { bootstrap: service.bootstrap },
    maxRedirects: 0,
  });
  if (response.status() !== 200) throw Error("Unable to unlock the local room");
}

export async function openDesktop(
  service: LocalTransport,
  signal?: AbortSignal,
  ready?: (focus: () => Promise<void>) => void,
): Promise<void> {
  const env: Record<string, string> = {};
  for (const name of [
    "PATH",
    "HOME",
    "LANG",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
  ]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  const browser = await chromium.launch({
    headless: false,
    chromiumSandbox: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    env,
  });
  try {
    const context = await browser.newContext({ viewport: null });
    await enterRoom(context, service);
    const page = await context.newPage();
    const closed = new Promise<void>((done) => page.once("close", () => done()));
    await page.goto(service.origin);
    ready?.(() => page.bringToFront());
    if (!signal) await closed;
    else if (!signal.aborted)
      await Promise.race([
        closed,
        new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true })),
      ]);
  } finally {
    await browser.close();
  }
}
