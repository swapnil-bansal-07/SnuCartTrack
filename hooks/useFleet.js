'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

// Transport.
//
// Polling, not sockets. On a serverless platform a WebSocket needs a separate
// always-on gateway, and an SSE stream pins one function instance per open tab
// whether the student is looking at it or not. A 2-second poll of a ~2 KB
// gzipped snapshot behind `s-maxage=1` collapses a thousand simultaneous
// viewers into roughly one origin request per second at the edge -- a ~500:1
// fan-out reduction that a socket layer cannot match without extra machinery.
//
// The latency cost of polling is paid back by dead reckoning: each cart ships
// the next ~260 m of its own route, so the browser advances it along that
// polyline at 60 fps and only uses the network to correct drift. Perceived
// latency is a frame, not a poll.

const BASE_INTERVAL = 2000;
const HIDDEN_INTERVAL = 30000;
const MAX_BACKOFF = 20000;

export function useFleet() {
  const [snapshot, setSnapshot] = useState(null);
  const [reference, setReference] = useState(null);
  const [status, setStatus] = useState('connecting'); // connecting|live|stalled|error
  const [lastOkAt, setLastOkAt] = useState(0);

  const skewRef = useRef(0);          // serverNow - clientNow, EWMA
  const skewSeenRef = useRef(false);
  const failuresRef = useRef(0);
  const timerRef = useRef(null);
  const abortRef = useRef(null);
  const mountedRef = useRef(true);

  const serverNow = useCallback(() => Date.now() + skewRef.current, []);

  const poll = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const sentAt = Date.now();
    try {
      const res = await fetch('/api/snapshot', { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const recvAt = Date.now();
      // Half the round trip is a decent estimate of one-way delay.
      const observedSkew = data.t - (sentAt + (recvAt - sentAt) / 2);
      skewRef.current = skewSeenRef.current
        ? skewRef.current * 0.82 + observedSkew * 0.18
        : observedSkew;
      skewSeenRef.current = true;

      if (!mountedRef.current) return;
      // Never let a delayed response overwrite a newer one.
      setSnapshot((prev) => (prev && prev.t > data.t ? prev : data));
      setStatus('live');
      setLastOkAt(recvAt);
      failuresRef.current = 0;
    } catch (e) {
      if (e?.name === 'AbortError' || !mountedRef.current) return;
      failuresRef.current += 1;
      setStatus(failuresRef.current > 2 ? 'error' : 'stalled');
    }
  }, []);

  // Adaptive schedule: full rate when visible, near-idle in a background tab,
  // exponential backoff while the network is unhappy.
  useEffect(() => {
    mountedRef.current = true;
    let stopped = false;

    const schedule = () => {
      if (stopped) return;
      const hidden = typeof document !== 'undefined' && document.hidden;
      const backoff = Math.min(MAX_BACKOFF, BASE_INTERVAL * 2 ** failuresRef.current);
      const wait = hidden ? HIDDEN_INTERVAL : failuresRef.current ? backoff : BASE_INTERVAL;
      timerRef.current = setTimeout(async () => {
        await poll();
        schedule();
      }, wait);
    };

    poll().then(schedule);

    const onVisible = () => {
      if (document.hidden) return;
      clearTimeout(timerRef.current);
      failuresRef.current = 0;
      poll().then(schedule);
    };
    const onOnline = onVisible;

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onVisible);

    return () => {
      stopped = true;
      mountedRef.current = false;
      clearTimeout(timerRef.current);
      abortRef.current?.abort();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onVisible);
    };
  }, [poll]);

  // Static reference data: stops, loop geometry, campus outline. Fetched once.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/network');
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json();
        if (!cancelled) setReference(data);
      } catch {
        if (!cancelled) setReference({ error: true, stops: [], loops: [], roads: [] });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  return { snapshot, reference, status, lastOkAt, serverNow, refresh: poll };
}

/** Cumulative metric measure of a [lng,lat] path, cached on the array. */
function measure(path) {
  if (path.__cum) return path.__cum;
  const cum = [0];
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const dLat = (path[i][1] - path[i - 1][1]) * 111132;
    const dLng = (path[i][0] - path[i - 1][0]) * 111412 * Math.cos(path[i][1] * Math.PI / 180);
    total += Math.hypot(dLat, dLng);
    cum.push(total);
  }
  Object.defineProperty(path, '__cum', { value: cum, enumerable: false });
  return cum;
}

/**
 * Where a cart is *right now*, given a fix that is up to ~2 s old.
 * Advances along the cart's own projected path at its reported speed.
 */
export function deadReckon(cart, nowServer) {
  if (!cart.path || cart.path.length < 2 || cart.state === 'offline' || cart.state === 'depot') {
    return { lng: cart.lng, lat: cart.lat, heading: cart.heading, advanced: 0 };
  }
  const elapsed = Math.max(0, Math.min(15, (nowServer - cart.ts) / 1000));
  const dist = cart.speed * elapsed;
  const cum = measure(cart.path);
  const total = cum[cum.length - 1];
  if (total <= 0) return { lng: cart.lng, lat: cart.lat, heading: cart.heading, advanced: 0 };

  const d = Math.min(dist, total);
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const span = cum[i] - cum[i - 1] || 1;
  const f = (d - cum[i - 1]) / span;
  const a = cart.path[i - 1];
  const b = cart.path[i];
  const lng = a[0] + (b[0] - a[0]) * f;
  const lat = a[1] + (b[1] - a[1]) * f;

  const y = Math.sin((b[0] - a[0]) * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180);
  const x =
    Math.cos(a[1] * Math.PI / 180) * Math.sin(b[1] * Math.PI / 180) -
    Math.sin(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.cos((b[0] - a[0]) * Math.PI / 180);
  const heading = cart.speed > 0.4 ? ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360 : cart.heading;

  return { lng, lat, heading, advanced: d };
}

/** Countdown that keeps ticking between polls instead of freezing for 2 s. */
export function liveSeconds(eta, snapshotT, nowServer) {
  if (!eta) return null;
  const drift = Math.max(0, (nowServer - snapshotT) / 1000);
  return Math.max(0, Math.round(eta.seconds - drift));
}
