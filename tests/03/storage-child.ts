import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "../../src/app/index.ts";

const app = await openApp(process.argv[2] ?? "");
const room = await app.execute({ op: "open" });
if (room.kind !== "room") throw new Error("No disposable room");
const first = await app.execute({
  op: "post",
  scope: room.scope,
  id: "seed",
  expected: 0,
  text: "Prior durable content",
});
if (first.kind !== "receipt") throw new Error("No seed");
process.send?.({ kind: "ready", room: { ...room, cursor: first.cursor } });
process.once("message", async () => {
  writeFileSync(join(process.env.ROOM_FAULT_DIR ?? "", "armed"), "");
  const outcome = await app.execute({
    op: "post",
    scope: room.scope,
    id: "interrupted",
    expected: first.cursor,
    text: "Atomic message",
  });
  const after = await app.execute({
    op: "post",
    scope: room.scope,
    id: "blocked",
    expected: first.cursor,
    text: "Must remain unsaved",
  });
  const durable = await app.execute({ op: "read", scope: room.scope });
  process.send?.({ kind: "result", outcome, after, durable });
  await app.close();
});
