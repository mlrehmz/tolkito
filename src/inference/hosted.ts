export type HostedReservation = {
  attempt: string;
  maximum: number;
  selected: boolean;
  disclosed: boolean;
  eligible: boolean;
};

type ReservationResult = { kind: "reserved" | "denied" | "over-budget" | "conflict" };
type Settlement = { kind: "unknown" } | { kind: "confirmed"; cost: number };

/** Offline accounting seam only; it cannot dispatch or authorize a hosted request. */
export function hostedLedger(cap: number): {
  reserve(input: HostedReservation): ReservationResult;
  settle(attempt: string, result: Settlement): void;
  snapshot(): { cap: number; held: number; spent: number };
} {
  if (!Number.isSafeInteger(cap) || cap < 0) throw new Error("Invalid hosted cap");
  const reservations = new Map<string, { maximum: number; cost?: number }>();
  let held = 0;
  let spent = 0;
  return {
    reserve(input) {
      if (
        input.selected !== true ||
        input.disclosed !== true ||
        input.eligible !== true ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(input.attempt) ||
        !Number.isSafeInteger(input.maximum) ||
        input.maximum < 0
      )
        return { kind: "denied" };
      const previous = reservations.get(input.attempt);
      if (previous) return { kind: previous.maximum === input.maximum ? "reserved" : "conflict" };
      if (input.maximum > cap - held - spent) return { kind: "over-budget" };
      reservations.set(input.attempt, { maximum: input.maximum });
      held += input.maximum;
      return { kind: "reserved" };
    },
    settle(attempt, result) {
      const reservation = reservations.get(attempt);
      if (!reservation) throw new Error("Unknown reservation");
      if (result.kind === "unknown") return;
      if (
        !Number.isSafeInteger(result.cost) ||
        result.cost < 0 ||
        result.cost > reservation.maximum
      )
        throw new Error("Invalid settlement");
      if (reservation.cost !== undefined) {
        if (reservation.cost !== result.cost) throw new Error("Settlement conflict");
        return;
      }
      reservation.cost = result.cost;
      held -= reservation.maximum;
      spent += result.cost;
    },
    snapshot() {
      return { cap, held, spent };
    },
  };
}
