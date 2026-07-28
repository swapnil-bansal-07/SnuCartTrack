import { route } from './graph.js';
import { closestOnSegment, bearingGap, bearing, clamp } from './geo.js';
import { SIM } from './sim.js';

// ETA model.
//
// Straight-line distance / current speed is rejected outright: it is wrong by
// 40-70% on a campus with a ring road, and it returns Infinity every time a
// cart is stopped at a stop -- which is precisely when students are looking.
//
// Instead:
//   distance  <- along the matched service loop, or A* over the road graph
//   speed     <- prior blended with observed, never the instantaneous value
//   dwell     <- explicit per-stop boarding time for every stop in between
//   result    <- a range plus a confidence, not a false-precision point value

export const ETA = {
  // Prior for a loaded cart including acceleration, speed bumps and pedestrians.
  TYPICAL_MOVING_MPS: 3.55,
  MIN_EFFECTIVE_MPS: 2.0,
  MAX_EFFECTIVE_MPS: 5.4,
  OBSERVED_WEIGHT: 0.3,
  LOOP_MATCH_METRES: 38,
  STALE_AFTER_MS: 12000,
  OFFLINE_AFTER_MS: 45000,
  MAX_HORIZON_SECONDS: 2700
};

function dwellFor(s) {
  const isHub = typeof s === 'string'
    ? /hostel|dining|library|gate/i.test(s)
    : (s?.kind === 'hub' || /hostel|dining|library|gate/i.test(s?.name || s?.id || ''));
  return isHub ? SIM.HUB_DWELL_SECONDS : SIM.DWELL_SECONDS;
}

/**
 * Match a position to a service loop, using heading to break ties between
 * out-and-back sections of the same loop. Returns null if nothing is close.
 */
export function matchLoop(network, lng, lat, heading, onlyLoopId = null) {
  const { fwd } = network.graph.proj;
  const [px, py] = fwd(lng, lat);
  const candidates = [];

  for (const loop of network.loops) {
    if (onlyLoopId && loop.id !== onlyLoopId) continue;
    let bestForLoop = null;
    for (let i = 1; i < loop.coords.length; i++) {
      const a = loop.coords[i - 1];
      const b = loop.coords[i];
      const [ax, ay] = fwd(a[0], a[1]);
      const [bx, by] = fwd(b[0], b[1]);
      const r = closestOnSegment(px, py, ax, ay, bx, by);
      const offset = Math.sqrt(r.d2);
      if (offset > ETA.LOOP_MATCH_METRES) continue;
      const segHeading = bearing(a[0], a[1], b[0], b[1]);
      const gap = heading == null ? 0 : bearingGap(heading, segHeading);
      // Direction matters: a loop is one-way by construction, so a cart
      // travelling against it is almost certainly on a different loop.
      const score = offset + (gap / 90) * 26;
      if (!bestForLoop || score < bestForLoop.score) {
        const segLen = loop.cum[i] - loop.cum[i - 1];
        bestForLoop = {
          loop,
          distAlong: loop.cum[i - 1] + r.t * segLen,
          offset, gap, score
        };
      }
    }
    if (bestForLoop) candidates.push(bestForLoop);
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.score - b.score);
  const best = candidates[0];

  let confidence = 1.0;
  if (!onlyLoopId && candidates.length >= 2) {
    const margin = candidates[1].score - best.score;
    if (margin <= 4.0) {
      confidence = Math.max(0.1, Math.round((margin / 4.0) * 0.4 * 100) / 100);
    } else if (margin < 10.0) {
      confidence = 0.5 + Math.round(((margin - 4.0) / 6.0) * 0.4 * 100) / 100;
    }
  }
  best.confidence = confidence;
  return best;
}

/** Blend the observed speed with the fleet prior. Never trust a single sample. */
export function effectiveSpeed(observedMps, moving) {
  const obs = moving ? clamp(observedMps || 0, 0.5, 7) : ETA.TYPICAL_MOVING_MPS;
  const blended = ETA.OBSERVED_WEIGHT * obs + (1 - ETA.OBSERVED_WEIGHT) * ETA.TYPICAL_MOVING_MPS;
  return clamp(blended, ETA.MIN_EFFECTIVE_MPS, ETA.MAX_EFFECTIVE_MPS);
}

/**
 * Seconds and metres from a cart to a stop.
 * Prefers the loop (cheap, ordered, knows the intermediate stops); falls back
 * to A* for a cart that has wandered off its service pattern.
 */
export function distanceToStop(network, cart, stop) {
  if (cart.loop && cart.loop.total > 0) {
    const target = cart.loop.stopAt.find((s) => s.id === stop.id);
    if (target) {
      const total = cart.loop.total;
      const d = Math.max(0, ((target.dist - cart.distAlong) % total + total) % total);
      // Count boarding stops strictly between here and there.
      let intermediate = 0;
      for (const s of cart.loop.stopAt) {
        const rel = (s.dist - cart.distAlong + total) % total;
        if (rel > 6 && rel < d - 6) intermediate += dwellFor(s);
      }
      return { metres: d, dwellSeconds: intermediate, via: 'loop' };
    }
  }
  if (!cart.snap || !stop.snapped) return null;
  const r = route(
    network.graph,
    {
      edge: network.graph.edges[cart.snap.edgeIdx],
      dist: cart.snap.dist,
      heading: cart.heading,
      speed: cart.speed
    },
    { edge: network.graph.edges[stop.snapped.edgeIdx], dist: stop.snapped.dist }
  );
  if (!r) return null;
  return { metres: r.distance, dwellSeconds: 0, via: 'graph' };
}

/**
 * Confidence in [0,1]. Drives whether the UI shows "4 min" or "4-6 min".
 * Deliberately visible to the user: an ETA that hides its own uncertainty is
 * how transit apps lose trust.
 */
export function confidence({ ageMs, accuracy, via, seconds, matchOffset, offService }) {
  if (offService) return 0;
  let c = 0.96;
  if (ageMs > ETA.STALE_AFTER_MS) c -= Math.min(0.42, ((ageMs - ETA.STALE_AFTER_MS) / 1000) * 0.018);
  if (accuracy > 12) c -= Math.min(0.25, (accuracy - 12) / 90);
  if (via === 'graph') c -= 0.18;                     // no known service pattern
  if (matchOffset != null) c -= Math.min(0.12, matchOffset / 320);
  // Horizon decay: a 20-minute prediction on a shared road is a guess.
  c *= Math.exp(-seconds / 1500);
  return clamp(c, 0.05, 0.98);
}

/** Asymmetric interval: carts run late far more often than early. */
export function interval(seconds, conf) {
  const s = Math.max(0, seconds);
  const spread = clamp(1 - conf, 0, 1);
  const lo = Math.max(0, Math.round(s * (1 - spread * 0.4)));
  const hi = Math.max(lo, Math.round(s * (1 + spread * 0.75)));
  return { lo, hi };
}

/** Full ETA for one cart to one stop, or null if unreachable. */
export function computeEta(network, cart, stop, now) {
  if (cart.state === 'offline' || cart.offService) return null;
  const d = distanceToStop(network, cart, stop);
  if (!d) return null;

  const speed = effectiveSpeed(cart.speed, cart.state === 'moving');
  let seconds = d.metres / speed + d.dwellSeconds;

  // A cart currently boarding still has to finish boarding.
  if (cart.state === 'dwell' && d.metres > 12) seconds += 8;
  if (seconds > ETA.MAX_HORIZON_SECONDS) return null;

  const ageMs = Math.max(0, now - cart.ts);
  const conf = confidence({
    ageMs,
    accuracy: cart.accuracy ?? 10,
    via: d.via,
    seconds,
    matchOffset: cart.matchOffset,
    offService: cart.offService
  });

  return {
    cartId: cart.id,
    stopId: stop.id,
    seconds: Math.round(seconds),
    metres: Math.round(d.metres),
    via: d.via,
    confidence: Math.round(conf * 100) / 100,
    ...interval(seconds, conf),
    arriving: seconds <= 45
  };
}

/** Top-N soonest carts for every stop. */
export function etaTable(network, carts, now, limit = 3) {
  const table = {};
  for (const stop of network.stops) {
    const rows = [];
    for (const cart of carts) {
      const e = computeEta(network, cart, stop, now);
      if (e) rows.push(e);
    }
    rows.sort((a, b) => a.seconds - b.seconds);
    table[stop.id] = rows.slice(0, limit);
  }
  return table;
}
