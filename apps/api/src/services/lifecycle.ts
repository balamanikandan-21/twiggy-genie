/**
 * Order-status simulator.
 *
 * There is no background job. Status is a pure function of (placed_at, now,
 * prep, eta, sim_speed, cancelled_at): whenever anyone reads an order, we work
 * out where it must be by now. That makes it deterministic, testable with a
 * fake clock, and immune to server restarts or Render's free-tier sleep.
 *
 * Timeline, in simulated minutes after placement:
 *   0              PLACED
 *   1              ACCEPTED
 *   2              PREPARING
 *   2 + prep       OUT_FOR_DELIVERY
 *   max(eta, ...)  DELIVERED
 */
export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

/** Orders can be cancelled only before the kitchen starts cooking. */
export const CANCELLABLE: readonly OrderStatus[] = ["PLACED", "ACCEPTED"];

export interface TimingInput {
  placedAt: Date;
  prepMinutes: number;
  etaMinutes: number;
  simSpeed: number;
  cancelledAt: Date | null;
}

export function stageOffsets(o: Pick<TimingInput, "prepMinutes" | "etaMinutes">): number[] {
  const out = 2 + o.prepMinutes;
  return [0, 1, 2, out, Math.max(o.etaMinutes, out + 3)];
}

export function statusAt(o: TimingInput, now = new Date()) {
  const offsets = stageOffsets(o);
  const realMs = (simMin: number) => (simMin * 60_000) / o.simSpeed;
  const at = (i: number) => new Date(o.placedAt.getTime() + realMs(offsets[i]!));
  const evaluateAt = o.cancelledAt && o.cancelledAt < now ? o.cancelledAt : now;
  const elapsedSimMin = ((evaluateAt.getTime() - o.placedAt.getTime()) * o.simSpeed) / 60_000;

  let idx = 0;
  offsets.forEach((m, i) => {
    if (elapsedSimMin >= m) idx = i;
  });
  const reached = STATUSES.slice(0, idx + 1).map((s, i) => ({ status: s as OrderStatus, at: at(i).toISOString() }));

  if (o.cancelledAt) {
    return {
      status: "CANCELLED" as OrderStatus,
      timeline: [...reached, { status: "CANCELLED" as OrderStatus, at: o.cancelledAt.toISOString() }],
      next_status: null,
      next_status_at: null,
      delivered_by: null,
    };
  }
  const done = idx === STATUSES.length - 1;
  return {
    status: STATUSES[idx] as OrderStatus,
    timeline: reached,
    next_status: done ? null : STATUSES[idx + 1]!,
    next_status_at: done ? null : at(idx + 1).toISOString(),
    delivered_by: at(STATUSES.length - 1).toISOString(),
  };
}
