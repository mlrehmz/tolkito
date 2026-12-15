import type { DatabaseSync } from "node:sqlite";
import type { Lab } from "../store/evolution.ts";
import type { Task } from "../store/turns.ts";

// Sources always point backwards in the committed log. One ordered pass covers
// explicit replies, quoted partial batches and follow-ups across fork cutoffs.
export function withdrawOutput(
  db: DatabaseSync,
  affected: (timeline: string, revision: number) => boolean,
) {
  const attempts = new Set<string>();
  const outputs = new Set<string>();
  const rows = db.prepare(`SELECT id,timeline,type,links FROM main.events
    WHERE type IN ('running','batch','completed') ORDER BY cursor`);
  for (const row of rows.iterate()) {
    const { attempt, generation } = JSON.parse(String(row.links));
    if (!attempt) continue;
    if (row.type === "running") {
      if (
        generation &&
        (affected(String(row.timeline), generation.scriptBase) ||
          generation.sources?.some((id: string) => outputs.has(id)))
      )
        attempts.add(attempt);
    } else if (attempts.has(attempt)) outputs.add(String(row.id));
  }
  if (!attempts.size) return;
  db.prepare(`UPDATE main.events SET payload=NULL,links=json_remove(links,'$.generation')
    WHERE type IN ('running','batch') AND json_extract(links,'$.attempt') IN (SELECT value FROM json_each(?))`).run(
    JSON.stringify([...attempts]),
  );

  // An in-flight provider may still deliver a late batch. Fence it in storage
  // before signalling the runner and keep its slot until termination.
  const root = db.prepare("SELECT id FROM branches WHERE parent IS NULL").get()?.id;
  const records = db
    .prepare(`SELECT ? AS branch,key,value FROM main.metadata WHERE key IN ('tasks','experiments')
    UNION ALL SELECT branch,key,value FROM branchData WHERE key IN ('tasks','experiments')`)
    .all(String(root));
  for (const row of records) {
    let value: Task[] | Lab;
    if (row.key === "tasks") {
      const list: Task[] = JSON.parse(String(row.value));
      const stale = new Set<string>();
      value = list.filter((task) => {
        if (
          !(task.attempt && attempts.has(task.attempt)) &&
          !(task.replyTo && outputs.has(task.replyTo)) &&
          !(task.dependency && stale.has(task.dependency))
        )
          return true;
        stale.add(task.id);
        if (!["running", "stopping", "uncertain"].includes(task.state)) return false;
        task.afterStop = "stale";
        if (task.state !== "uncertain") task.state = "stopping";
        return true;
      });
      if (!stale.size) continue;
    } else {
      const lab: Lab = JSON.parse(String(row.value));
      lab.observations = lab.observations.filter((item) => !outputs.has(item.source));
      lab.studies = lab.studies.filter(
        (study) => !study.proposal.evidence.some((id) => outputs.has(id)),
      );
      value = lab;
    }
    if (row.branch === root)
      db.prepare("UPDATE main.metadata SET value=? WHERE key=?").run(
        JSON.stringify(value),
        String(row.key),
      );
    else
      db.prepare("UPDATE branchData SET value=? WHERE branch=? AND key=?").run(
        JSON.stringify(value),
        String(row.branch),
        String(row.key),
      );
  }
}
