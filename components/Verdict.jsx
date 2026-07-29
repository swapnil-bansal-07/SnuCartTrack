'use client';

import { Walk } from './Icons';

const WALK_MPS = 1.35;      // brisk student pace
const DETOUR = 1.22;        // straight line to actual walkable path
const RIDE_MPS = 3.55;      // matches the server's speed prior
const DWELL = 24;

function minutes(seconds) {
  if (seconds < 60) return '<1 min';
  return `${Math.round(seconds / 60)} min`;
}

function walkTime(origin, destination) {
  if (!origin || !destination || origin.id === destination.id) return null;
  const straight = Math.hypot(
    (destination.lat - origin.lat) * 111132,
    (destination.lng - origin.lng) * 97900
  );
  return (straight * DETOUR) / WALK_MPS;
}

/**
 * Wait-or-walk decision engine.
 */
function decide({ etaSeconds, origin, destination, loops, cart }) {
  if (!destination || !origin || destination.id === origin.id) return null;

  const straight = Math.hypot(
    (destination.lat - origin.lat) * 111132,
    (destination.lng - origin.lng) * 97900
  );
  const walkSeconds = (straight * DETOUR) / WALK_MPS;

  let ride = null;
  const loop = cart ? loops.find((l) => l.id === cart.loopId) : null;
  if (loop?.stopAt) {
    const a = loop.stopAt.find((s) => s.id === origin.id);
    const b = loop.stopAt.find((s) => s.id === destination.id);
    if (a && b) {
      const total = loop.lengthMetres;
      const leg = ((b.dist - a.dist) % total + total) % total;
      const between = loop.stopAt.filter((s) => {
        const rel = ((s.dist - a.dist) % total + total) % total;
        return rel > 6 && rel < leg - 6;
      }).length;
      ride = leg / RIDE_MPS + between * DWELL;
    }
  }
  if (ride == null) ride = (straight * 1.45) / RIDE_MPS + DWELL;

  const total = etaSeconds + ride;
  const margin = walkSeconds - total;

  if (margin > 90) {
    return { verdict: 'Wait', why: 'sooner', saved: margin, walkSeconds, rideTotal: total, mode: 'wait' };
  }
  if (margin < -90) {
    return { verdict: 'Walk', why: 'faster', saved: -margin, walkSeconds, rideTotal: total, mode: 'walk' };
  }
  return { verdict: 'Either', why: 'level', saved: Math.abs(margin), walkSeconds, rideTotal: total, mode: 'even' };
}

export default function Verdict({
  stop, eta, cart, seconds, loops, destination, onClearDestination
}) {
  // ── No stop selected: show nothing ──
  if (!stop) return null;

  // ── ETA: only when a stop is selected ──
  const hasCart = !!(eta && cart);
  const arriving = hasCart && seconds < 45;
  const etaText = !hasCart
    ? 'NO CARTS'
    : arriving
      ? 'ARRIVING'
      : `ETA  ${Math.floor(seconds / 60)} MIN`;

  // ── Walk time: only when BOTH origin and destination are selected ──
  const wSec = walkTime(stop, destination);

  return (
    <div className="verdict-block">
      {/* Giant ETA */}
      <div className={`huge-eta${arriving ? ' is-arriving' : ''}`} aria-live="polite">
        {etaText}
      </div>

      {/* Walk box: only shows when both stops are picked */}
      {destination && wSec && (
        <div className="walk-box">
          <Walk style={{ color: '#00FF66', flex: 'none', width: 22, height: 22 }} />
          <span className="walk-text">
            <strong>Walk to {destination.name}</strong>
            <span className="walk-dash"> — </span>
            about {minutes(wSec)} on foot.
          </span>
        </div>
      )}
    </div>
  );
}

export { decide, minutes, walkTime };
