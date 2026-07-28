'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';

// The fastest real tracker: an Android phone in the cart with this page open.
//
// It is the MVP hardware recommendation made executable. No app store, no
// firmware, no SIM procurement -- a spare phone on the cart's 12 V USB socket
// and a bookmark. Wake Lock keeps the screen alive, fixes are buffered to
// localStorage when the campus Wi-Fi drops, and the whole thing is 200 lines.
//
// Update cadence is adaptive because a 1 Hz fix from a parked cart is pure
// battery waste: moving 1.5 s, crawling 3 s, stopped 12 s heartbeat.

const CADENCE = { moving: 1500, slow: 3000, stopped: 12000 };
const BUFFER_KEY = 'ct-device-buffer';
const ID_KEY = 'ct-device-id';
const KEY_KEY = 'ct-device-key';
const LOOP_KEY = 'ct-device-loop';

export default function DevicePage() {
  const [cartId, setCartId] = useState('');
  const [deviceKey, setDeviceKey] = useState('');
  const [loopId, setLoopId] = useState('');
  const [running, setRunning] = useState(false);
  const [fix, setFix] = useState(null);
  const [log, setLog] = useState([]);
  const [buffered, setBuffered] = useState(0);
  const [sent, setSent] = useState(0);
  const [url, setUrl] = useState('');

  const watchRef = useRef(null);
  const timerRef = useRef(null);
  const lastRef = useRef(null);
  const wakeRef = useRef(null);

  const say = useCallback((msg, kind = 'info') => {
    setLog((l) => [{ t: new Date().toLocaleTimeString(), msg, kind }, ...l].slice(0, 40));
  }, []);

  useEffect(() => {
    try {
      setCartId(localStorage.getItem(ID_KEY) || '');
      setDeviceKey(localStorage.getItem(KEY_KEY) || '');
      setLoopId(localStorage.getItem(LOOP_KEY) || '');
      setBuffered(JSON.parse(localStorage.getItem(BUFFER_KEY) || '[]').length);
    } catch {}
    setUrl(window.location.href);
  }, []);

  const readBuffer = () => {
    try { return JSON.parse(localStorage.getItem(BUFFER_KEY) || '[]'); } catch { return []; }
  };
  const writeBuffer = (arr) => {
    try { localStorage.setItem(BUFFER_KEY, JSON.stringify(arr.slice(-120))); } catch {}
    setBuffered(Math.min(arr.length, 120));
  };

  const flush = useCallback(async (id, key) => {
    const pending = readBuffer();
    if (!pending.length) return;
    try {
      const res = await fetch('/api/gps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(key ? { 'x-device-key': key } : {}) },
        body: JSON.stringify({ cartId: id, fixes: pending.slice(0, 60) })
      });
      const json = await res.json();
      if (res.status === 401) { say('Rejected: device key invalid', 'bad'); return; }
      if (res.status === 429) { say('Rate limited, backing off', 'warn'); return; }
      writeBuffer(pending.slice(json.accepted + json.rejected));
      setSent((n) => n + (json.accepted || 0));
      if (json.rejected) say(`${json.accepted} accepted, ${json.rejected} rejected (${json.errors?.[0]?.code || 'unknown'})`, 'warn');
    } catch {
      say('Network unavailable — buffering locally', 'warn');
    }
  }, [say]);

  const start = async () => {
    const id = cartId.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/.test(id)) { say('Enter a valid cart id, e.g. SNU-01', 'bad'); return; }
    if (!navigator.geolocation) { say('This browser has no Geolocation API', 'bad'); return; }
    try {
      localStorage.setItem(ID_KEY, id);
      localStorage.setItem(KEY_KEY, deviceKey);
      localStorage.setItem(LOOP_KEY, loopId);
    } catch {}

    try { wakeRef.current = await navigator.wakeLock?.request('screen'); } catch {}

    watchRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        lastRef.current = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          speed: pos.coords.speed == null || Number.isNaN(pos.coords.speed) ? 0 : Math.max(0, pos.coords.speed),
          heading: pos.coords.heading == null || Number.isNaN(pos.coords.heading) ? null : pos.coords.heading,
          accuracy: pos.coords.accuracy,
          ts: pos.timestamp,
          ...(loopId ? { loopId } : {})
        };
        setFix(lastRef.current);
      },
      (err) => say(`Location error: ${err.message}`, 'bad'),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 12000 }
    );

    const tick = async () => {
      const f = lastRef.current;
      if (f) {
        const battery = await navigator.getBattery?.().then((b) => b.level).catch(() => null);
        const pending = readBuffer();
        pending.push({ ...f, ts: Date.now(), battery: battery ?? undefined, deviceState: f.speed > 0.9 ? 'moving' : 'idle' });
        writeBuffer(pending);
        await flush(id, deviceKey.trim());
      }
      const speed = lastRef.current?.speed ?? 0;
      const next = speed > 2 ? CADENCE.moving : speed > 0.5 ? CADENCE.slow : CADENCE.stopped;
      timerRef.current = setTimeout(tick, next);
    };
    tick();
    setRunning(true);
    say(`Reporting as ${id}`, 'good');
  };

  const stop = () => {
    if (watchRef.current != null) navigator.geolocation.clearWatch(watchRef.current);
    clearTimeout(timerRef.current);
    wakeRef.current?.release?.();
    wakeRef.current = null;
    setRunning(false);
    say('Stopped reporting', 'info');
  };

  useEffect(() => () => { clearTimeout(timerRef.current); wakeRef.current?.release?.(); }, []);

  const colour = { good: 'var(--go)', warn: 'var(--sodium)', bad: 'var(--crimson)', info: 'var(--text-3)' };

  return (
    <main className="page" style={{ maxWidth: 620 }}>
      <a className="wordmark" href="/">
        <span className="snu">SNU</span><span className="name">Cart<em>Track</em></span>
      </a>
      <h1>Cart tracker</h1>
      <p>
        Mount this phone in the cart, enter its id and tap start. It reports position every 1.5
        seconds while moving and drops to a 12-second heartbeat when parked. If the campus network
        drops out, fixes are stored on the phone and flushed when it returns.
      </p>

      {url && (
        <div className="hcard" style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
          {url.includes('localhost') || url.includes('127.0.0.1') ? (
            <div>
              <h3 style={{ margin: '0 0 4px' }}>Scan from cart phone</h3>
              <p style={{ margin: 0, fontSize: 12, lineHeight: 1.4, color: 'var(--sodium)' }}>
                You are accessing this page via <code>localhost</code>. To open this tracker on a mobile phone, open this page using your computer's LAN IP (e.g. <code>http://192.168.1.X:3000/device</code>) so a QR code is generated.
              </p>
            </div>
          ) : (
            <>
              <div style={{ background: '#fff', padding: 8, borderRadius: 8, flex: 'none', display: 'grid' }}>
                <QRCodeSVG value={url} size={80} />
              </div>
              <div>
                <h3 style={{ margin: '0 0 4px' }}>Scan from cart phone</h3>
                <p style={{ margin: 0, fontSize: 12, lineHeight: 1.4 }}>
                  Scan this to open the tracker on your mobile device over the campus network.
                </p>
              </div>
            </>
          )}
        </div>
      )}

      <div className="hcard">
        <h3>Device</h3>
        <div style={{ display: 'grid', gap: 10 }}>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>Cart id</span>
            <input
              className="search" style={{ margin: 0, padding: '10px 12px' }}
              value={cartId} onChange={(e) => setCartId(e.target.value.toUpperCase())}
              placeholder="SNU-01" disabled={running} autoCapitalize="characters"
            />
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>Assigned service loop (optional)</span>
            <select
              className="search" style={{ margin: 0, padding: '10px 12px', background: 'var(--card)', color: 'var(--text)' }}
              value={loopId} onChange={(e) => setLoopId(e.target.value)}
              disabled={running}
            >
              <option value="">Auto-detect (Nearest loop)</option>
              <option value="academic">Academic Loop (Yellow)</option>
              <option value="residence">Residence Loop (Blue)</option>
              <option value="perimeter">Perimeter Loop (Purple)</option>
            </select>
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>Device key (only if the server requires one)</span>
            <input
              className="search" style={{ margin: 0, padding: '10px 12px' }} type="password"
              value={deviceKey} onChange={(e) => setDeviceKey(e.target.value)}
              placeholder="optional" disabled={running}
            />
          </label>
          <div style={{ display: 'flex', gap: 10 }}>
            {running
              ? <button className="btn ghost" onClick={stop}>Stop reporting</button>
              : <button className="btn" onClick={start}>Start reporting</button>}
            <a className="btn ghost" href="/">Open the map</a>
          </div>
        </div>
      </div>

      <div className="hcard">
        <h3>
          <span className="state-dot" style={{ background: running ? 'var(--go)' : 'var(--gone)' }} />
          Last fix
        </h3>
        {fix ? (
          <dl>
            <dt>lat, lng</dt><dd>{fix.lat.toFixed(6)}, {fix.lng.toFixed(6)}</dd>
            <dt>accuracy</dt><dd>{Math.round(fix.accuracy)} m</dd>
            <dt>speed</dt><dd>{(fix.speed * 3.6).toFixed(1)} km/h</dd>
            <dt>heading</dt><dd>{fix.heading == null ? 'unavailable' : `${Math.round(fix.heading)}°`}</dd>
            <dt>sent</dt><dd>{sent}</dd>
            <dt>buffered</dt><dd>{buffered}</dd>
          </dl>
        ) : (
          <p style={{ margin: 0 }}>Waiting for a GPS fix. Outdoors this takes a few seconds.</p>
        )}
      </div>

      <div className="hcard">
        <h3>Activity</h3>
        {log.length === 0 && <p style={{ margin: 0 }}>Nothing yet.</p>}
        <div style={{ display: 'grid', gap: 4, fontFamily: 'var(--f-mono)', fontSize: 11 }}>
          {log.map((l, i) => (
            <div key={i} style={{ color: colour[l.kind] }}>
              <span style={{ color: 'var(--text-3)' }}>{l.t}</span>{'  '}{l.msg}
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
