import { setTimeout as delay } from "node:timers/promises";
import { openApp } from "../../src/app/index.ts";

const app = await openApp(process.env.PROFILE ?? "", undefined, {
  model: "test",
  async *stream() {
    process.send?.("dispatch");
    yield { type: "delta", sequence: 1, text: "The bus stopped." };
    yield { type: "done", tokens: 1 };
  },
});
const room = await app.execute({ op: "open" });
if (room.kind !== "room") throw Error("No room");
const { scope } = room;
await app.execute({ op: "send", scope, id: "first", expected: 0, text: "Ending" });
if (process.env.MODE === "full") {
  for (let i = 0; i < 200; i++) {
    const result = await app.execute({
      op: "send",
      scope,
      id: "blocked",
      expected: 999,
      text: "Later",
    });
    if (result.kind === "error" && result.code === "unavailable") {
      process.send?.(await app.execute({ op: "feed", scope, after: 0 }));
      break;
    }
    await delay(10);
  }
  await app.close();
}
