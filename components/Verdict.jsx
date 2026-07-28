'use client';

import { Walk, Pin, Info } from './Icons';

const WALK_MPS = 1.35;      // brisk student pace
const DETOUR = 1.22;        // straight line to actual walkable path
const RIDE_MPS = 3.55;      // matches the server's speed prior
const DWELL = 24;

function minutes(seconds) {
  if (seconds == null || seconds < 0) return '—';
  if (seconds < 60) return '<1 min';
  const m = Math.round(seconds / 60);
  return `${m} min`;
}

function walkTime(from, to) {
  if (!from || !to || from.id === to.id) return null;
  const straight = Math.hypot(
    (to.lat - from.lat) * 111132,
    (to.lng - from.lng) * 97900
  );
  return Math.round((straight * DETOUR) / WALK_MPS);
}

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

/** Check if current time is within service hours (7 AM to 11 PM). */
function isServiceHours() {
  const h = new Date().getHours();
  return h >= 7 && h < 23;
}

export default function Verdict({
  stop, eta, cart, seconds, loops, destination, onClearDestination, onPickDestination, onPickOrigin
}) {
  // ── State 1: No stop selected ──────────────────────────────────────
  if (!stop) {
    return (
      <div className="verdict-card">
        <div className="verdict-row">
          <span className="verdict-icon">📍</span>
          <div className="verdict-field">
            <span className="verdict-label">Waiting At</span>
            <span className="verdict-value muted">
              Choose a stop
              <button className="change-btn" onClick={onPickOrigin}>add</button>
            </span>
          </div>
        </div>
      </div>
    );
  }

  const hasCart = !!(eta && cart);
  const wSec = destination ? walkTime(stop, destination) : null;
  const call = hasCart ? decide({ etaSeconds: seconds, origin: stop, destination, loops, cart }) : null;

  // ── Build the wait time display ────────────────────────────────────
  let waitDisplay, waitClass;
  if (hasCart) {
    const arriving = seconds < 45;
    if (arriving) {
      waitDisplay = 'Arriving now';
      waitClass = 'arriving';
    } else {
      waitDisplay = minutes(seconds);
      waitClass = 'active';
    }
  } else {
    if (!isServiceHours()) {
      waitDisplay = 'Resumes 7:00 AM';
      waitClass = 'inactive';
    } else {
      waitDisplay = 'No carts active';
      waitClass = 'inactive';
    }
  }

  return (
    <div className="verdict-card">
      {/* Row 1: Waiting At */}
      <div className="verdict-row">
        <span className="verdict-icon">📍</span>
        <div className="verdict-field">
          <span className="verdict-label">Waiting At</span>
          <span className="verdict-value">
            {stop.name}
            <button className="change-btn" onClick={onPickOrigin}>change</button>
          </span>
        </div>
      </div>

      {/* Row 2: Drop Location */}
      <div className="verdict-row">
        <span className="verdict-icon">📍</span>
        <div className="verdict-field">
          <span className="verdict-label">Drop Location</span>
          {destination ? (
            <span className="verdict-value">
              {destination.name}
              <button className="change-btn" onClick={onClearDestination}>clear</button>
            </span>
          ) : (
            <span className="verdict-value muted">
              Where are you going?
              <button className="change-btn" onClick={onPickDestination}>add</button>
            </span>
          )}
        </div>
      </div>

      {/* Row 3: Wait Time */}
      <div className="verdict-row">
        <span className="verdict-icon">⏱️</span>
        <div className="verdict-field">
          <span className="verdict-label">Wait Time</span>
          <span className={`verdict-wait ${waitClass}`}>{waitDisplay}</span>
        </div>
      </div>

      {/* Cart info badge (when a cart is coming) */}
      {hasCart && (
        <div className="verdict-cart-info">
          <span className="verdict-cart-badge">{cart.id}</span>
          <span className="verdict-cart-meta">
            {cart.loopName || 'Unassigned'}
            {' · '}
            {cart.state === 'moving'
              ? `${Math.round(cart.speed * 3.6)} km/h`
              : cart.state === 'dwell' ? 'boarding' : cart.state}
            {eta.metres != null && ` · ${eta.metres} m away`}
          </span>
        </div>
      )}

      {/* Suggestion box */}
      {call && (
        <div className={`verdict-suggestion ${call.mode}`}>
          {call.mode === 'walk' && <Walk style={{ color: 'var(--go)', flex: 'none', width: 18, height: 18 }} />}
          <div className="verdict-suggestion-text">
            {call.mode === 'wait' && (
              <>
                <strong>Wait for the cart</strong> — riding to {destination.name} gets you there ~{minutes(call.saved)} sooner than walking.
              </>
            )}
            {call.mode === 'walk' && (
              <>
                <strong>Walk instead</strong> — you'll reach {destination.name} ~{minutes(call.saved)} before the cart does.
              </>
            )}
            {call.mode === 'even' && (
              <>
                <strong>Either works</strong> — walking and riding to {destination.name} take about the same time.
              </>
            )}
          </div>
        </div>
      )}

      {/* Walk suggestion when no cart is available */}
      {!hasCart && destination && wSec && (
        <div className="verdict-suggestion walk">
          <Walk style={{ color: 'var(--go)', flex: 'none', width: 18, height: 18 }} />
          <div className="verdict-suggestion-text">
            <strong>Walk to {destination.name}</strong> — about {minutes(wSec)} on foot.
          </div>
        </div>
      )}
    </div>
  );
}

export { decide, minutes };
