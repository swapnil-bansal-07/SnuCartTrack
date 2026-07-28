import { FLEET } from './campus.js';
import { alongPolyline, hash01, clamp } from './geo.js';

// Synthetic telemetry for carts that have no real device reporting yet.
//
// It is a PURE FUNCTION OF THE CLOCK. No state, no timers, no background
// process. Every serverless instance computes byte-identical positions for
// the same millisecond, which is the only reason a simulator is viable on a
// stateless platform at all. It also means the browser can run the exact same
// function to interpolate between polls.
//
// Output is a raw GPS fix -- jitter included -- and it is fed through the same
// validate -> snap -> smooth -> publish pipeline as a real tracker. Nothing
// downstream knows or cares which carts are synthetic.

export const SIM = {
  CRUISE_MPS: 4.2,          // ~15 km/h, a realistic loaded golf cart
  DWELL_SECONDS: 22,        // boarding time at a stop
  HUB_DWELL_SECONDS: 34,    // Dining, hostels and the library take longer
  JITTER_METRES: 5.5,
  SERVICE_START_HOUR: 7,
  SERVICE_END_HOUR: 23
};

const PEAK_WINDOWS = [[8, 10], [12, 14], [17, 20]];

/** Minutes since local midnight in campus time (IST, UTC+5:30). */
function campusMinutes(now) {
  return ((now / 60000) + 330) % 1440;
}

function inService(cart, now) {
  const m = campusMinutes(now);
  const h = m / 60;
  if (h < SIM.SERVICE_START_HOUR || h >= SIM.SERVICE_END_HOUR) return false;
  if (cart.peakOnly) return PEAK_WINDOWS.some(([a, b]) => h >= a && h < b);
  return true;
}

/**
 * Precompute a loop schedule: per-leg durations plus dwell, giving a fixed
 * cycle time we can invert analytically.
 */
function schedule(loop, cart) {
  const key = `${loop.id}:${cart.id}`;
  if (schedule.cache.has(key)) return schedule.cache.get(key);

  const legs = [];
  const stops = loop.stopAt;
  let cycle = 0;
  for (let i = 0; i < stops.length; i++) {
    const a = stops[i];
    const b = stops[(i + 1) % stops.length];
    const dist = i === stops.length - 1 ? loop.total - a.dist : b.dist - a.dist;
    // Per-leg speed variation: deterministic, so it is stable across requests
    // but different per cart, which is what a real fleet looks like.
    const legSpeed = SIM.CRUISE_MPS * cart.speedFactor * (0.86 + 0.28 * hash01(cart.id, loop.id, i));
    const dwell = (a.kind === 'hub' || /hostel|dining|library|gate/i.test(a.name || a.id || '')) ? SIM.HUB_DWELL_SECONDS : SIM.DWELL_SECONDS;
    const travel = Math.max(4, dist / legSpeed);
    legs.push({ from: a, to: b, dist, startDist: a.dist, legSpeed, dwell, travel });
    cycle += travel + dwell;
  }
  const out = { legs, cycle, total: loop.total };
  schedule.cache.set(key, out);
  return out;
}
schedule.cache = new Map();

/**
 * Position of every synthetic cart at time `now`.
 * `exclude` is the set of cart ids that have real telemetry and must be
 * skipped -- a real device always wins over the simulator.
 */
export function simulateFleet(network, now, exclude = new Set()) {
  const loops = Object.fromEntries(network.loops.map((l) => [l.id, l]));
  const out = [];

  for (const cart of FLEET) {
    if (exclude.has(cart.id)) continue;
    const loop = loops[cart.loop];
    if (!loop) continue;

    const peakOnly = cart.id === 'SNU-08';
    if (!inService({ ...cart, peakOnly }, now)) {
      out.push({
        id: cart.id, label: cart.label, loopId: loop.id, loopName: loop.name,
        lat: loop.coords[0][1], lng: loop.coords[0][0],
        heading: 0, speed: 0, accuracy: 6, ts: now,
        battery: 1, deviceState: 'depot', synthetic: true, offService: true
      });
      continue;
    }

    const sch = schedule(loop, cart);
    let tau = ((now / 1000) + cart.phase * sch.cycle) % sch.cycle;

    let distAlong = 0;
    let speed = 0;
    let dwelling = false;
    let atStop = null;
    let nextStop = null;

    for (let i = 0; i < sch.legs.length; i++) {
      const leg = sch.legs[i];
      if (tau < leg.dwell) {
        distAlong = leg.startDist;
        speed = 0;
        dwelling = true;
        atStop = leg.from.id;
        nextStop = leg.to.id;
        break;
      }
      tau -= leg.dwell;
      if (tau < leg.travel) {
        const f = tau / leg.travel;
        // Ease in and out of each leg so acceleration looks physical.
        const eased = f < 0.12 ? (f * f) / 0.12 * 0.5 + f * 0.5
          : f > 0.88 ? f
          : f;
        distAlong = leg.startDist + leg.dist * eased;
        const accelWindow = clamp(Math.min(f / 0.12, (1 - f) / 0.12), 0.18, 1);
        speed = leg.legSpeed * accelWindow;
        nextStop = leg.to.id;
        atStop = null;
        break;
      }
      tau -= leg.travel;
    }

    const p = alongPolyline(loop.coords, loop.cum, distAlong % loop.total);

    // Raw GPS error: a slow random walk, not white noise, because that is how
    // multipath in a built-up campus actually behaves.
    const seed = Math.floor(now / 4000);
    const jr = SIM.JITTER_METRES * (0.35 + 0.65 * hash01(cart.id, seed));
    const ja = hash01(cart.id, seed, 'a') * Math.PI * 2;
    const dLat = (jr * Math.sin(ja)) / 111132;
    const dLng = (jr * Math.cos(ja)) / (111412 * Math.cos(p.lat * Math.PI / 180));

    const hoursIn = campusMinutes(now) / 60 - SIM.SERVICE_START_HOUR;
    const battery = clamp(0.98 - hoursIn * 0.045 - hash01(cart.id, 'b') * 0.08, 0.12, 1);

    out.push({
      id: cart.id,
      label: cart.label,
      loopId: loop.id,
      loopName: loop.name,
      lat: p.lat + dLat,
      lng: p.lng + dLng,
      heading: p.heading,
      speed,
      accuracy: 4 + 6 * hash01(cart.id, seed, 'acc'),
      ts: now,
      battery,
      deviceState: dwelling ? 'dwell' : 'moving',
      atStop,
      nextStop,
      distAlong: distAlong % loop.total,
      synthetic: true
    });
  }
  return out;
}
