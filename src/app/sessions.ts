import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

type Entry = { id: string; title: string };
export function sessions(root: string, open: (id: string) => Promise<void>) {
  const file = join(root, "sessions.json");
  return async (current: string, input: unknown) => {
    const { action, title, id } = input as Record<string, unknown>;
    if (!["create", "rename", "list", "open"].includes(String(action)))
      throw Error("Invalid action");
    // Child windows can outlive the first window. Serialize registry writes across processes.
    const writing = action === "create" || action === "rename";
    const lease = writing ? new DatabaseSync(join(root, ".sessions-owner.sqlite")) : undefined;
    let target = id;
    let items: Entry[] = [{ id: "home", title: "First session" }];
    try {
      lease?.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
      try {
        items = JSON.parse(readFileSync(file, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (writing) {
        if (typeof title !== "string" || !title.trim() || title.length > 80)
          throw Error("Invalid title");
        target = action === "create" ? randomUUID() : current;
        const next =
          action === "create"
            ? [...items, { id: String(target), title: title.trim() }]
            : items.map((i) => (i.id === current ? { ...i, title: title.trim() } : i));
        const tmp = file + randomUUID();
        writeFileSync(tmp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
        renameSync(tmp, file);
        items = next;
      }
    } finally {
      lease?.close();
    }
    if (action === "create" || action === "open") {
      if (
        typeof target !== "string" ||
        !items.some((i) => i.id === target) ||
        !/^(home|[a-f0-9-]{36})$/.test(target)
      )
        throw Error("Unknown session");
      if (target !== current) await open(target);
    }
    return { current, items };
  };
}
