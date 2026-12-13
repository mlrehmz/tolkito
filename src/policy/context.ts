import type { Evidence } from "../context/types.ts";

/** A reply or studio stage can include prose derived from a prior local read.
 * Until every quotation has independent transfer consent, keep it local. */
export function checkTransfer(sources: Evidence[], local: boolean, derived: boolean) {
  if (!local && derived && sources.some((source) => source.localOnly)) throw Error("local-only");
}
