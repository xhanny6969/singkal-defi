import { type Position, vestedQuantity } from "@unlockd/browser";

export const ADA = 1_000_000n;

export function ada(lovelace: bigint, digits = 2): string {
  const whole = Number(lovelace) / 1e6;
  return `${whole.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits })} ada`;
}

export function date(ms: number): string {
  return new Date(ms).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function short(hex: string, head = 8, tail = 6): string {
  return hex.length <= head + tail + 1 ? hex : `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

/** Ada figures of a position at `now`, from its datum and its UTxO. */
export function adaFigures(p: Position, now: number) {
  const entry = p.datum.vesting.find((a) => a.policyId === "" && a.assetName === "");
  const total = entry?.total ?? 0n;
  const vested = vestedQuantity(total, p.datum.startTime, p.datum.endTime, now);
  const mustStay = total - vested;
  const held = p.utxo.value.lovelace;
  // The lock also carries min-ada head-room that is not part of the schedule.
  const claimable = held > mustStay ? held - mustStay : 0n;
  return { total, vested, locked: mustStay, held, claimable: claimable > total ? total : claimable };
}

/** Fraction of the schedule elapsed at `now`, clamped to [0, 1]. */
export function progress(p: Position, now: number): number {
  const { startTime, endTime } = p.datum;
  if (now <= startTime) return 0;
  if (now >= endTime) return 1;
  return (now - startTime) / (endTime - startTime);
}
