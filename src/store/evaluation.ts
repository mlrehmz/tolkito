import { randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type BehaviorPin, pin, type Role } from "../agents/index.ts";
import {
  available,
  blind,
  type EvaluationAction,
  type RecoveryComponent,
  type Release,
  report,
} from "../evolution/evaluation.ts";
import type { Result, Scope } from "../studio/contracts.ts";
import { readLab, saveLab } from "./evolution.ts";
import { replySource } from "./reply.ts";

type Record = { action: EvaluationAction; event: string; scope: string };
type Registry = {
  releases: Release[];
  audit: Record[];
  recovered?: Partial<{ [R in Role]: BehaviorPin }>;
  blocked: { role: Role; version: number }[];
};
function registry(db: DatabaseSync): Registry {
  const row = db.prepare("SELECT value FROM main.metadata WHERE key='releases'").get();
  return row ? JSON.parse(String(row.value)) : { releases: [], audit: [], blocked: [] };
}
function key(scope: Scope, role: Role) {
  return JSON.stringify(["behavior", scope.project, scope.timeline, role]);
}
export function selection(db: DatabaseSync, scope: Scope, role: Role): BehaviorPin {
  const row = db.prepare("SELECT value FROM metadata WHERE key=?").get(key(scope, role));
  return row ? JSON.parse(String(row.value)) : pin(role, scope);
}
export function stable(db: DatabaseSync, scope: Scope, role: Role): BehaviorPin {
  const data = registry(db);
  return (
    data.recovered?.[role] ??
    data.releases.findLast((r) => r.pin.role === role)?.pin ??
    selection(db, scope, role)
  );
}
export function nextVersion(db: DatabaseSync, base: BehaviorPin) {
  return (
    Math.max(
      base.version,
      ...registry(db)
        .releases.filter((r) => r.pin.role === base.role)
        .map((r) => r.pin.version),
    ) + 1
  );
}
export function nextSkillVersion(db: DatabaseSync, previous: number, id: string) {
  return (
    Math.max(
      previous,
      ...registry(db).releases.flatMap((r) =>
        r.pin.skills.filter((s) => s.id === id).map((s) => s.version),
      ),
    ) + 1
  );
}
export function blocked(db: DatabaseSync, identity: BehaviorPin) {
  return registry(db).blocked.some(
    (p) => p.role === identity.role && p.version === identity.version,
  );
}
export function releaseView(db: DatabaseSync, scope: Scope) {
  const data = registry(db);
  const studies = readLab(db).studies;
  return {
    releases: data.releases.map((r) => ({
      ...r,
      reproducible: studies.some((s) => s.id === r.study && s.status === "sealed"),
    })),
    selections: data.releases
      .map((r) => r.pin.role)
      .filter((role, index, all) => all.indexOf(role) === index)
      .map((role) => selection(db, scope, role)),
    audit: data.audit.filter((r) => r.scope === JSON.stringify(scope)),
    blocked: data.blocked,
  };
}
export function evaluate(db: DatabaseSync, scope: Scope, action: EvaluationAction, event: string) {
  const lab = readLab(db);
  if ("id" in action) {
    const study = lab.studies.find((s) => s.id === action.id);
    if (study?.status !== "sealed") return false;
    if (action.kind === "start") {
      if (study.review || study.pairs.length !== study.proposal.plan.inputs.length) return false;
      study.review = study.pairs.map(() => ({ id: randomUUID(), reverse: randomInt(2) === 1 }));
    } else if (action.kind === "judge") {
      const sample = study.review?.find((c) => c.id === action.caseId);
      if (!sample || sample.judgment) return false;
      const { choice, dimensions, note, hardFailure } = action;
      sample.judgment = { choice, dimensions, note, hardFailure };
    } else {
      const evidence = study.review && report(study.pairs, study.review);
      const data = registry(db);
      const current = stable(db, scope, study.variant.role);
      if (
        !evidence ||
        !available(evidence) ||
        blocked(db, study.variant) ||
        blocked(db, study.baseline) ||
        action.base !== study.baseline.version ||
        action.candidate !== study.variant.version ||
        study.variant.version !== nextVersion(db, current) ||
        JSON.stringify(current) !== JSON.stringify(study.baseline) ||
        data.releases.some((r) => r.study === study.id)
      )
        return false;
      if (study.proposal.evidence.some((id) => !lab.observations.some((o) => o.source === id)))
        return false;
      const selectionBefore = selection(db, scope, current.role);
      db.prepare("INSERT OR IGNORE INTO metadata VALUES(?,?)").run(
        key(scope, current.role),
        JSON.stringify(selectionBefore),
      );
      if (data.recovered) delete data.recovered[current.role];
      data.releases.push({
        pin: study.variant,
        previous: current,
        study: study.id,
        reason: action.reason,
        event,
        scope: JSON.stringify(scope),
      });
      for (const other of lab.studies)
        if (other.proposal.role === current.role && other.status === "authorized") {
          other.status = "proposed";
          other.reason = "Stable version changed. Compare again.";
          delete other.consent;
        }
      saveRegistry(db, data, scope, action, event);
    }
    saveLab(db, lab);
    return true;
  }
  const data = registry(db);
  const current = selection(db, scope, action.role);
  const target =
    data.releases
      .flatMap((r) => [r.pin, r.previous])
      .find((p) => p.role === action.role && p.version === action.version) ??
    (current.version === action.version ? current : undefined);
  if (!target) return false;
  if (action.kind === "quarantine" || action.kind === "dispute") {
    if (blocked(db, target)) return false;
    if (action.kind === "dispute" && !target.validatedLessons.length) return false;
    data.blocked.push({ role: target.role, version: target.version });
    for (const study of lab.studies) {
      if (study.baseline.role !== target.role || study.baseline.version !== target.version)
        continue;
      if (study.status === "running" || study.status === "authorized") {
        study.status = "failed";
        study.reason = "Baseline withdrawn";
        delete study.consent;
      }
    }
    saveLab(db, lab);
  } else {
    const recoversBaseline =
      action.kind === "restore" && blocked(db, stable(db, scope, action.role));
    if (
      !("expected" in action) ||
      action.expected !== current.version ||
      blocked(db, target) ||
      (target.version === current.version && !recoversBaseline)
    )
      return false;
    if (
      action.kind === "recommend" &&
      action.source &&
      !replySource(db, scope, action.source, false)?.text.trim()
    )
      return false;
    if (recoversBaseline) {
      data.recovered ??= {};
      data.recovered[action.role] = target;
    }
    if (action.kind !== "recommend")
      db.prepare("INSERT OR REPLACE INTO metadata VALUES(?,?)").run(
        key(scope, action.role),
        JSON.stringify(target),
      );
  }
  saveRegistry(db, data, scope, action, event);
  return true;
}
function saveRegistry(
  db: DatabaseSync,
  data: Registry,
  scope: Scope,
  action: EvaluationAction,
  event: string,
) {
  data.audit.push({ event, scope: JSON.stringify(scope), action });
  db.prepare("INSERT OR REPLACE INTO main.metadata VALUES('releases',?)").run(JSON.stringify(data));
}
export function inspectEvaluation(db: DatabaseSync, scope: Scope, id: string): Result {
  const study = readLab(db).studies.find((s) => s.id === id);
  if (!study?.review || study.status !== "sealed") return { kind: "error", code: "denied" };
  const result = report(study.pairs, study.review);
  if (!result) return { kind: "blind", id, cases: blind(study.pairs, study.review) };
  const current = stable(db, scope, study.variant.role);
  const { pairs, claimed, review, ...details } = study;
  return {
    kind: "revealed",
    study: details,
    report: result,
    current: current.version,
    eligible:
      available(result) &&
      study.variant.version === nextVersion(db, current) &&
      JSON.stringify(current) === JSON.stringify(study.baseline) &&
      !blocked(db, study.variant) &&
      !blocked(db, study.baseline),
  };
}

export function restoreOptions(
  db: DatabaseSync,
  scope: Scope,
  role: Role,
  version: number,
  components?: RecoveryComponent[],
) {
  const current = selection(db, scope, role);
  const target = registry(db)
    .releases.flatMap((r) => [r.pin, r.previous])
    .find((p) => p.role === role && p.version === version);
  if (!target) return;
  const patched = components
    ? { ...current, ...Object.fromEntries(components.map((key) => [key, target[key]])) }
    : undefined;
  return {
    current,
    target,
    combination: patched
      ? {
          components,
          changes: Object.fromEntries(
            (components ?? []).map((key) => [key, { before: current[key], after: target[key] }]),
          ),
          requiresComparison: true as const,
        }
      : undefined,
    blocked: blocked(db, target),
    retainsExperience: true,
    recoversBaseline: blocked(db, stable(db, scope, role)),
    mixedComponents: "A different combination requires a new comparison",
  };
}
