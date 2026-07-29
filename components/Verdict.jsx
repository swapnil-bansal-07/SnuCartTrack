'use client';

import { Walk, Info } from './Icons';

const WALK_MPS = 1.35;      // brisk student pace
const DETOUR = 1.22;        // straight line to actual walkable path
const RIDE_MPS = 3.55;      // matches the server's speed prior
const DWELL = 24;

function clock(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return { m: String(m), s: String(s).padStart(2, '0') };
}

function minutes(seconds) {
  if (seconds < 60) return '<1 min';
  return `${Math.round(seconds / 60)} min`;
}

/**
 * Wait-or-walk. This is the question a student is actually asking, and it is
 * answerable from data we already have, so the product answers it directly
 * instead of making them do the arithmetic while standing in the sun.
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
  const arriving = seconds < 45;
  const etaText = (!eta || !cart) 
    ? 'ETA' 
    : arriving 
      ? 'ARRIVING' 
      : `ETA ${Math.floor(seconds / 60)} MIN`;

  const call = decide({ etaSeconds: seconds || 0, origin: stop, destination, loops, cart });

  return (
    <div className="verdict" style={{ padding: '0 16px' }}>
      <div className="huge-eta">
        {etaText}
      </div>

      <div className="wow-minimal">
        <Walk style={{ color: '#00FF66', flex: 'none', width: 20, height: 20 }} />
        {call && (
          <span className="wow-text">
            {call.mode === 'walk' 
              ? `Walk to ${destination.name} - saves ${minutes(call.saved)}`
              : call.mode === 'wait'
                ? `Wait for cart - saves ${minutes(call.saved)}`
                : `Walk or wait - about the same`}
            <button onClick={onClearDestination} style={{ marginLeft: 'auto', color: 'var(--text-3)', textDecoration: 'underline', fontSize: 11, background: 'none', border: 'none', cursor: 'pointer' }}>clear</button>
          </span>
        )}
      </div>
    </div>
  );
}

export { decide, minutes };
