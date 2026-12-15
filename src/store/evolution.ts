import type { DatabaseSync } from "node:sqlite";
import { isRole, roles } from "../agents/index.ts";
import { candidate } from "../evolution/candidate.ts";
import type { Action, EvolutionView, Pair, Study } from "../evolution/types.ts";
import type { Scope } from "../studio/contracts.ts";
import { blocked, nextSkillVersion, nextVersion, stable } from "./evaluation.ts";
import { replySource } from "./reply.ts";

export type RecordState = Study & {
  pairs: Pair[];
  claimed?: boolean;
  review?: import("../evolution/evaluation.ts").Case[];
};
export type Lab = { studies: RecordState[]; observations: EvolutionView["observations"] };
export function readLab(db: DatabaseSync): Lab {
  const saved = db.prepare("SELECT value FROM metadata WHERE key='experiments'").get();
  return saved ? JSON.parse(String(saved.value)) : { studies: [], observations: [] };
}
export function saveLab(db: DatabaseSync, lab: Lab) {
  db.prepare("INSERT OR REPLACE INTO metadata VALUES('experiments',?)").run(JSON.stringify(lab));
}
export function overview(db: DatabaseSync, scope: Scope): EvolutionView {
  const { studies, observations } = readLab(db);
  return {
    observations,
    blindIds: studies
      .filter((s) => s.status === "sealed" && s.review?.some((sample) => !sample.judgment))
      .map((s) => s.id),
    studies: studies
      .filter((s) => !s.review || s.review.every((sample) => sample.judgment))
      .map(({ pairs, claimed, review, ...publicStudy }) => publicStudy),
    stable: roles.map((role) => stable(db, scope, role)),
  };
}
export function change(db: DatabaseSync, scope: Scope, action: Action, event: string) {
  const lab = readLab(db);
  if (action.kind === "observe") {
    const row = db
      .prepare(
        `SELECT actor FROM events WHERE id=? AND type='completed' AND project=? AND timeline=? AND room=? AND thread=?
         AND json_extract(links,'$.trigger') IS NOT 'workspace status'`,
      )
      .get(action.source, scope.project, scope.timeline, scope.room, scope.thread);
    if (
      !isRole(row?.actor) ||
      !replySource(db, scope, action.source, false)?.text.trim() ||
      lab.observations.some((o) => o.source === action.source)
    )
      return false;
    lab.observations.push({ source: action.source, role: row.actor, tactic: action.tactic });
  } else if (action.kind === "propose") {
    const evidence = lab.observations.filter((o) => action.evidence.includes(o.source));
    if (
      !evidence.length ||
      evidence.length !== action.evidence.length ||
      !evidence.some((o) => o.role === action.role)
    )
      return false;
    if (
      action.author !== "creator" &&
      !evidence.some(
        (o) => o.source === action.author && [action.role, "Director"].includes(o.role),
      )
    )
      return false;
    const base = overview(db, scope).stable.find((p) => p.role === action.role);
    const manifest = base && candidate(action, base, event);
    if (!manifest) return false;
    manifest.variant.version = nextVersion(db, manifest.baseline);
    if (action.field === "skill" && action.after) {
      const skill = manifest.variant.skills.find((s) => s.id === action.before);
      if (skill) {
        const next = nextSkillVersion(db, skill.version - 1, skill.id);
        manifest.variant.brief = manifest.variant.brief.replace(
          `${skill.id}@${skill.version}:`,
          () => `${skill.id}@${next}:`,
        );
        skill.version = next;
        manifest.cost = Buffer.byteLength(manifest.variant.brief);
        if (manifest.cost > action.budget) return false;
      }
    }
    for (const old of lab.studies)
      if (old.proposal.role === action.role && old.status === "authorized") {
        old.status = "proposed";
        delete old.consent;
      }
    const tasteCursor = Number(
      db.prepare("SELECT coalesce(max(cursor),0) AS n FROM events WHERE type='memory'").get()?.n,
    );
    lab.studies.push({
      ...manifest,
      configuration: {
        tasteCursor,
        profile: "excluded",
        runtime: process.version,
        maxTokens: 512,
        policy: 1,
        settings: "local provider defaults; one shared adapter",
      },
      status: "proposed",
      attempts: 0,
      pairs: [],
    });
  } else {
    const study = lab.studies.find((s) => s.id === action.id);
    if (!study || study.status === "disposed") return false;
    if (action.kind === "dispose") {
      study.status = "disposed";
      study.pairs = [];
      delete study.review;
      delete study.claimed;
      study.reason = "Creator disposed of evidence";
    } else {
      const current = overview(db, scope).stable.find((p) => p.role === study.proposal.role);
      if (
        !current ||
        JSON.stringify(current) !== JSON.stringify(study.baseline) ||
        blocked(db, study.baseline) ||
        blocked(db, study.variant)
      )
        return false;
      if (action.kind === "authorize") {
        if (study.status !== "proposed" || (study.proposal.field === "persona" && !action.identity))
          return false;
        study.consent = { event, identity: action.identity };
        study.status = "authorized";
      } else {
        if (study.status !== "authorized" || lab.studies.some((s) => s.status === "running"))
          return false;
        study.status = "running";
      }
    }
  }
  saveLab(db, lab);
  return true;
}
export function claimStudy(db: DatabaseSync) {
  const lab = readLab(db);
  const study = lab.studies.find((s) => s.status === "running" && !s.claimed);
  if (!study) return;
  study.claimed = true;
  saveLab(db, lab);
  return study;
}
export function settle(
  db: DatabaseSync,
  id: string,
  result: { pairs: Pair[]; attempts: number; reason?: string },
  checkpoint = false,
) {
  const lab = readLab(db);
  const study = lab.studies.find((s) => s.id === id && s.status === "running" && s.claimed);
  if (!study) return false;
  Object.assign(study, result);
  if (!checkpoint) study.status = result.reason ? "failed" : "sealed";
  saveLab(db, lab);
  return true;
}
export function interrupt(db: DatabaseSync) {
  const lab = readLab(db);
  for (const s of lab.studies)
    if (s.status === "running") {
      s.status = "failed";
      s.reason = s.claimed
        ? "Interrupted comparison, outcome uncertain"
        : "Interrupted before dispatch";
      saveLab(db, lab);
    }
}

export function forgetStudies(db: DatabaseSync, first: number) {
  const lab = readLab(db);
  const affected = new Set(
    lab.observations
      .filter((o) =>
        db.prepare("SELECT 1 FROM events WHERE id=? AND cursor>=?").get(o.source, first),
      )
      .map((o) => o.source),
  );
  if (!affected.size) return;
  lab.observations = lab.observations.filter((o) => !affected.has(o.source));
  lab.studies = lab.studies.filter((s) => !s.proposal.evidence.some((id) => affected.has(id)));
  saveLab(db, lab);
}
