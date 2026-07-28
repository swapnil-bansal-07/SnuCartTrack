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
  if (!stop) {
    return (
      <div className="verdict">
        <div className="verdict-eyebrow">Select a stop</div>
        <div className="countdown"><span className="word">Choose a stop</span></div>
        <p className="note" style={{ marginTop: 12 }}>
          Select any stop on the map or from the menu above to see live arrival times and walk-vs-wait recommendations.
        </p>
      </div>
    );
  }

  if (!eta || !cart) {
    return (
      <div className="verdict">
        <div className="verdict-eyebrow">Next cart to {stop.name}</div>
        <div className="countdown"><span className="word">No cart en route</span></div>
        <p className="note" style={{ marginTop: 12 }}>
          Nothing is currently heading to this stop. Service runs 07:00 to 23:00; carts also pause
          between loops. Pick another stop, or check the fleet below to see where everything is.
        </p>
      </div>
    );
  }

  const arriving = seconds < 45;
  const { m, s } = clock(seconds);
  const span = Math.max(eta.hi, 30);
  const pct = (v) => `${Math.min(100, Math.max(0, (v / (span * 1.12)) * 100))}%`;
  const call = decide({ etaSeconds: seconds, origin: stop, destination, loops, cart });
  const confLabel = eta.confidence >= 0.85 ? 'high' : eta.confidence >= 0.6 ? 'fair' : 'low';

  return (
    <div className="verdict">
      <div className="verdict-eyebrow">
        <span>Next cart to {stop.name}</span>
      </div>

      <div className={`countdown${arriving ? ' is-arriving' : ''}`} aria-live="polite" aria-atomic="true">
        {arriving ? (
          <span className="word">Arriving</span>
        ) : (
          <>
            <span>
              <span className="tick">{m}</span>
              <span style={{ opacity: 0.35 }}>:</span>
              <span key={s} className="tick roll">{s}</span>
            </span>
            <span className="unit">min</span>
          </>
        )}
      </div>

      <div className="range" title="Arrival window, widened when confidence drops">
        <span>{eta.confidence >= 0.85 ? minutes(eta.seconds) : `${minutes(eta.lo)}–${minutes(eta.hi)}`}</span>
        <span className="range-bar" aria-hidden="true">
          <i style={{ left: pct(eta.lo), right: `calc(100% - ${pct(eta.hi)})` }} />
          <b style={{ left: pct(seconds) }} />
        </span>
      </div>

      <div className="cart-line">
        <span className="badge">{cart.id}</span>
        <span className="meta">
          <strong>{cart.loopName || 'Unassigned'}</strong>
          {' · '}
          {cart.state === 'moving'
            ? `${Math.round(cart.speed * 3.6)} km/h`
            : cart.state === 'dwell' ? 'boarding' : cart.state}
          {eta.metres != null && ` · ${eta.metres} m out`}
        </span>
        <span className="conf">{confLabel}</span>
      </div>

      {call && (
        <div className={`wow${call.mode === 'walk' ? ' is-walk' : ''}`}>
          {call.mode === 'walk' ? <Walk style={{ color: 'var(--go)', flex: 'none' }} /> : null}
          <span className="verdict-word">{call.verdict}</span>
          <span className="why">
            {call.mode === 'wait' && (
              <>Riding to <strong>{destination.name}</strong> gets you there about{' '}
                <strong>{minutes(call.saved)}</strong> sooner than walking.</>
            )}
            {call.mode === 'walk' && (
              <>You&apos;ll reach <strong>{destination.name}</strong> about{' '}
                <strong>{minutes(call.saved)}</strong> before this cart does.</>
            )}
            {call.mode === 'even' && (
              <>Walking and riding to <strong>{destination.name}</strong> land within a minute of
                each other. Take whichever you prefer.</>
            )}
            {' '}
            <button
              onClick={onClearDestination}
              style={{ color: 'var(--text-3)', textDecoration: 'underline', fontSize: 12 }}
            >
              clear
            </button>
          </span>
        </div>
      )}
    </div>
  );
}

export { decide, minutes };
