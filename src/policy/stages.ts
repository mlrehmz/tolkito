import type { Mode } from "../direction/types.ts";
/** An approved scope is always required. Execution recovery remains a separate mandatory check. */
export function requiresApproval(mode: Mode, stage: string): boolean {
  return (
    stage === "brief" ||
    mode === "supervised" ||
    (mode === "collaborative" && (stage === "objection" || stage === "final"))
  );
}
