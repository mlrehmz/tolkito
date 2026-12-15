import { isRole } from "../agents/index.ts";
import type { Studio } from "../direction/index.ts";
import type { Step } from "../direction/plan.ts";
import type { replySource } from "./reply.ts";

export function stageContext(
  state: Studio,
  step: Pick<Step, "needs" | "owner">,
  read: (id: string) => ReturnType<typeof replySource>,
) {
  const needed = new Set<string>();
  function include(id: string) {
    if (needed.has(id) || (id === "followup" && !state.issue && !state.done[id])) return;
    needed.add(id);
    state.view.plan.find((item) => item.id === id)?.needs.forEach(include);
  }
  step.needs.forEach(include);
  const sources: string[] = [];
  const blocks: string[] = [];
  for (const stage of state.view.plan) {
    if (!needed.has(stage.id)) continue;
    const event = state.done[stage.id];
    const quote = event ? read(event) : null;
    if (!event || !quote?.text.trim()) return null;
    const purpose = step.needs.includes(stage.id) ? "direct prerequisite" : "supporting background";
    sources.push(event);
    const own = state.teamSessions?.[step.owner]?.work[stage.id] === event;
    blocks.push(
      `${quote.author} · ${stage.id} (${purpose}${own ? ", your committed work" : ""})\n${quote.text}`,
    );
    const peer = state.team
      ? state.teamEvidence?.[stage.id]
      : state.peerEvidence?.stage === stage.id
        ? state.peerEvidence
        : undefined;
    if (peer) {
      const answer = read(peer.response);
      if (!answer?.text.trim()) return null;
      sources.push(peer.response);
      blocks.push(
        `${answer.author} · consultation for ${stage.id} (${purpose})\nQuestion: ${peer.question}\n${answer.text}`,
      );
    }
  }
  return { sources, text: blocks.join("\n\n") };
}

/** Recognize one bounded consultation after a line break or a completed sentence. */
export function consultation(answer: string, owner: Step["owner"]) {
  const line = answer.match(/(?:\n|(?<=[.!?])[ \t]+)Consult ([A-Za-z]+): ([^\r\n]+)$/u);
  const role = line?.[1];
  const question = line?.[2]?.trim();
  if (!line || !isRole(role) || role === owner || !question || Buffer.byteLength(question) > 512)
    return null;
  const draft = answer.slice(0, line.index).trimEnd();
  if (!draft.trim() || /^Consult |(?<=[.!?])[ \t]+Consult /m.test(draft)) return null;
  return { role, question, draft };
}
