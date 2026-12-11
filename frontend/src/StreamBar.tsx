import type { Position } from "@unlockd/browser";

import { date, progress } from "./format";

// The identity motif (see DESIGN.md): one strip per position, vested part
// filled, locked part left as paper, an ink line for "now".
export function StreamBar({ position, now }: { position: Position; now: number }) {
  const p = progress(position, now);
  const pct = Math.round(p * 1000) / 10;
  return (
    <figure className="stream">
      <div
        className="stream-track"
        role="img"
        aria-label={`${pct}% of the schedule has vested`}
      >
        <div className="stream-fill" style={{ width: `${pct}%` }} />
        {p > 0 && p < 1 && <div className="stream-now" style={{ left: `${pct}%` }} />}
      </div>
      <figcaption className="stream-scale">
        <span>{date(position.datum.startTime)}</span>
        <span>{pct}% vested</span>
        <span>{date(position.datum.endTime)}</span>
      </figcaption>
    </figure>
  );
}
