/** Preserve FIFO within each class. After two creator turns, service the oldest ready studio task. */
export function choose<T extends { stage?: string; invitation?: string }>(
  ready: T[],
  streak: number,
): T | undefined {
  const human = ready.find((t) => !t.stage && !t.invitation);
  const studio = ready.find((t) => t.stage || t.invitation);
  return streak >= 2 ? (studio ?? human) : (human ?? studio);
}
