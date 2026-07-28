'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFleet, liveSeconds } from '@/hooks/useFleet';
import Verdict, { minutes } from './Verdict';
import StopPicker from './StopPicker';
import { Pin, Caret, Sun, Moon, Crosshair, Plus, Minus, Info } from './Icons';

const MapCanvas = dynamic(() => import('./MapCanvas'), {
  ssr: false,
  loading: () => <div className="map-wrap" style={{ background: 'var(--bg)' }} />
});

const DEFAULT_STOP = 'main-gate';
const STORE_KEY = 'ct-stop';
const THEME_KEY = 'ct-theme';

function ago(ms) {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 2) return 'just now';
  if (s < 60) return `${s}s ago`;
  return `${Math.round(s / 60)}m ago`;
}

export default function Tracker() {
  const { snapshot, reference, status, lastOkAt, serverNow } = useFleet();
  const [theme, setTheme] = useState('dark');
  const [stopId, setStopId] = useState(DEFAULT_STOP);
  const [destId, setDestId] = useState(null);
  const [picker, setPicker] = useState(null); // 'origin' | 'destination' | null
  const [detent, setDetent] = useState('peek');
  const [mapApi, setMapApi] = useState(null);
  const [userPos, setUserPos] = useState(null);
  const [focusCart, setFocusCart] = useState(null);
  const [tick, setTick] = useState(0);
  const [isEditor, setIsEditor] = useState(false);
  const panelRef = useRef(null);
  const dragRef = useRef(null);

  // Re-render twice a second so countdowns tick between polls.
  useEffect(() => {
    setIsEditor(typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('admin') === 'true');
    const t = setInterval(() => setTick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);

  // Theme + remembered stop.
  useEffect(() => {
    try {
      const t = localStorage.getItem(THEME_KEY);
      const sys = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      setTheme(t === 'dark' || t === 'light' ? t : sys);
      const url = new URL(window.location.href);
      const fromUrl = url.searchParams.get('stop');
      const saved = fromUrl || localStorage.getItem(STORE_KEY);
      if (saved) setStopId(saved);
    } catch { /* private mode: defaults are fine */ }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch {}
  }, [theme]);

  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, stopId); } catch {}
    const url = new URL(window.location.href);
    url.searchParams.set('stop', stopId);
    window.history.replaceState({}, '', url);
  }, [stopId]);

  const stops = reference?.stops || [];
  const stop = useMemo(() => stops.find((s) => s.id === stopId) || null, [stops, stopId]);
  const destination = useMemo(() => stops.find((s) => s.id === destId) || null, [stops, destId]);

  const queue = snapshot?.etas?.[stopId] || [];
  const top = queue[0] || null;
  const topCart = top ? snapshot.carts.find((c) => c.id === top.cartId) : null;
  const now = serverNow();
  const secs = top ? liveSeconds(top, snapshot.t, now) : null;

  const onSelectStop = useCallback((id) => {
    setStopId(id);
    const s = stops.find((x) => x.id === id);
    if (s) mapApi?.flyToStop?.(s);
  }, [stops, mapApi]);

  // Bottom sheet drag.
  const onGrabStart = (e) => {
    if (window.innerWidth > 860) return;
    dragRef.current = { y: e.clientY, detent };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onGrabEnd = (e) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    const dy = e.clientY - d.y;
    const order = ['peek', 'half', 'full'];
    let i = order.indexOf(d.detent);
    if (dy < -46) i = Math.min(2, i + 1);
    else if (dy > 46) i = Math.max(0, i - 1);
    else i = d.detent === 'peek' ? 1 : d.detent === 'full' ? 1 : 0;
    setDetent(order[i]);
  };

  const mode = snapshot?.mode;
  const loading = !snapshot || !reference;

  return (
    <div className="shell">
      <MapCanvas
        theme={theme}
        reference={reference}
        snapshot={snapshot}
        serverNow={serverNow}
        selectedStop={stopId}
        targetCartId={focusCart || top?.cartId || null}
        onSelectStop={onSelectStop}
        onMapReady={setMapApi}
      />

      <header className="topbar">
        <a className="wordmark" href="/" aria-label="SNU CartTrack home">
          <span className="snu">SNU</span>
          <span className="name">Cart<em>Track</em></span>
        </a>
        <span className="spacer" />
        <a href="/device" style={{ display: 'inline-flex', alignItems: 'center', padding: '0 12px', height: '30px', borderRadius: '15px', background: 'var(--sodium)', color: 'var(--sodium-ink)', fontSize: '12px', fontWeight: '600', textDecoration: 'none', letterSpacing: '0.02em', flex: 'none' }}>Driver App</a>
        {isEditor ? (
          <a href="/" style={{ display: 'inline-flex', alignItems: 'center', padding: '0 12px', height: '30px', borderRadius: '15px', background: 'var(--gone)', color: '#fff', fontSize: '12px', fontWeight: '600', textDecoration: 'none', letterSpacing: '0.02em', flex: 'none' }}>Exit Editor</a>
        ) : (
          <a href="/?admin=true" style={{ display: 'inline-flex', alignItems: 'center', padding: '0 12px', height: '30px', borderRadius: '15px', background: 'var(--go)', color: '#000', fontSize: '12px', fontWeight: '600', textDecoration: 'none', letterSpacing: '0.02em', flex: 'none' }}>Edit Stops</a>
        )}
        <span
          className={`chip ${status === 'live' && mode === 'live' ? 'is-live' : mode === 'synthetic' ? 'is-demo' : ''}`}
          title={
            mode === 'synthetic'
              ? 'No tracker is reporting yet — positions are generated by the built-in simulator'
              : 'Positions from live GPS devices'
          }
        >
          <span className={`dot ${status === 'live' ? 'pulse' : ''}`} />
          {status !== 'live' ? (status === 'error' ? 'Offline' : 'Reconnecting') :
            mode === 'synthetic' ? 'Demo data' : mode === 'mixed' ? 'Partly live' : 'Live'}
        </span>
        <button
          className="icon-btn"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
        >
          {theme === 'dark' ? <Sun /> : <Moon />}
        </button>
      </header>

      <div className="map-controls">
        <button className="icon-btn" onClick={() => mapApi?.locate?.((p) => { if (p) setUserPos(p); })} aria-label="Find my location"><Crosshair /></button>
        <button className="icon-btn" onClick={() => mapApi?.zoomIn?.()} aria-label="Zoom in"><Plus /></button>
        <button className="icon-btn" onClick={() => mapApi?.zoomOut?.()} aria-label="Zoom out"><Minus /></button>
      </div>

      <div className="legend" aria-hidden="true">
        <div className="row"><span className="swatch" style={{ background: 'var(--go)' }} />Moving</div>
        <div className="row"><span className="swatch" style={{ background: 'var(--wait)' }} />At a stop</div>
        <div className="row"><span className="swatch" style={{ background: 'var(--gone)' }} />Off service</div>
        <div className="row"><span className="swatch" style={{ background: 'var(--sodium)' }} />Your cart&apos;s path</div>
      </div>

      <section className="panel" data-detent={detent} ref={panelRef} aria-label="Arrivals">
        <div
          className="grabber"
          onPointerDown={onGrabStart}
          onPointerUp={onGrabEnd}
          role="button"
          tabIndex={0}
          aria-label="Resize panel"
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') setDetent(detent === 'peek' ? 'half' : 'full');
            if (e.key === 'ArrowDown') setDetent(detent === 'full' ? 'half' : 'peek');
          }}
        >
          <i />
        </div>

        <div className="origin">
          <button className="origin-btn" onClick={() => setPicker('origin')}>
            <span className="pin"><Pin /></span>
            <span className="txt">
              <span className="eyebrow">Waiting at</span>
              <span className="val">{stop ? stop.name : 'Choose a stop'}</span>
            </span>
            <span className="caret"><Caret /></span>
          </button>
        </div>

        <div className="panel-scroll">
          {loading ? (
            <div style={{ paddingTop: 18 }}>
              <div className="sk" style={{ height: 12, width: 150, marginBottom: 16 }} />
              <div className="sk" style={{ height: 58, width: 210, marginBottom: 16 }} />
              <div className="sk" style={{ height: 44, marginBottom: 10 }} />
              <div className="sk" style={{ height: 44 }} />
            </div>
          ) : (
            <>
              <Verdict
                stop={stop}
                eta={top}
                cart={topCart}
                seconds={secs ?? 0}
                loops={reference.loops || []}
                destination={destination}
                onClearDestination={() => setDestId(null)}
              />

              {!destination && (
                <button
                  className="origin-btn"
                  style={{ marginTop: 12 }}
                  onClick={() => setPicker('destination')}
                >
                  <span className="pin" style={{ color: 'var(--text-3)' }}><Pin /></span>
                  <span className="txt">
                    <span className="eyebrow">Optional</span>
                    <span className="val" style={{ fontSize: 16, color: 'var(--text-2)' }}>
                      Where are you going?
                    </span>
                  </span>
                  <span className="caret"><Caret /></span>
                </button>
              )}

              {queue.length > 1 && (
                <>
                  <div className="section-head"><span>After that</span></div>
                  <div className="queue">
                    {queue.slice(1).map((e) => {
                      const c = snapshot.carts.find((x) => x.id === e.cartId);
                      const s = liveSeconds(e, snapshot.t, now);
                      return (
                        <button
                          key={e.cartId}
                          className="queue-row"
                          onClick={() => { setFocusCart(e.cartId); if (c) mapApi?.flyToCart?.(c.lng, c.lat); }}
                        >
                          <span className="t">{minutes(s)}</span>
                          <span className="who">
                            <b>{c?.label || e.cartId}</b>
                            {c?.loopName} · {e.metres} m
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              <div className="section-head">
                <span>Fleet · {snapshot.fleetSize} carts</span>
                <button onClick={() => mapApi?.fitCampus?.()}>Fit campus</button>
              </div>
              <div className="fleet">
                {snapshot.carts.length === 0 ? (
                  <div style={{ padding: '14px 12px', fontSize: 13, color: 'var(--text-3)', fontStyle: 'italic' }}>
                    No carts are currently active or broadcasting on campus.
                  </div>
                ) : (
                  snapshot.carts.map((c) => (
                    <button
                      key={c.id}
                      className="fleet-row"
                      aria-pressed={focusCart === c.id}
                      onClick={() => { setFocusCart(c.id === focusCart ? null : c.id); mapApi?.flyToCart?.(c.lng, c.lat); }}
                    >
                      <span className={`state-dot s-${c.state}`} />
                      <span className="id">{c.id}</span>
                      <span className="st">
                        {c.state === 'moving' ? `${c.loopName}` :
                          c.state === 'dwell' ? `Boarding${c.atStop ? ` · ${c.atStop.replace(/-/g, ' ')}` : ''}` :
                          c.state === 'depot' ? 'Off service' :
                          c.state === 'offline' ? `No signal · ${ago(c.ageMs)}` : 'Idle'}
                      </span>
                      <span className="v">
                        {c.state === 'moving' ? `${Math.round(c.speed * 3.6)} km/h` :
                          c.battery != null ? `${Math.round(c.battery * 100)}%` : ''}
                      </span>
                    </button>
                  ))
                )}
              </div>

              {mode === 'synthetic' && (
                <div className="banner">
                  <span className="mark"><Info /></span>
                  <span>
                    {snapshot.fleetSize === 0 ? (
                      <>
                        <b>No carts deployed.</b> The simulation fleet is currently cleared (0 carts).
                        Point a physical device or driver phone at <code>POST /api/gps</code> or open <code>/device</code> to begin live tracking.
                      </>
                    ) : (
                      <>
                        <b>These carts are simulated.</b> No tracker has reported yet, so the platform is
                        running its built-in fleet over the real campus road network. Every position here
                        goes through the same validation, road snapping and ETA pipeline a real device
                        would. Point a device at <code>POST /api/gps</code> and that cart switches to live
                        telemetry instantly.
                      </>
                    )}
                  </span>
                </div>
              )}

              <div className="section-head"><span>System</span></div>
              <dl className="meta-grid">
                <div className="meta-cell">
                  <dt>Road network</dt>
                  <dd>{snapshot.network.source === 'osm' ? 'OpenStreetMap' : 'Fallback'}</dd>
                </div>
                <div className="meta-cell">
                  <dt>Graph</dt>
                  <dd>{snapshot.network.edges} edges</dd>
                </div>
                <div className="meta-cell">
                  <dt>Last update</dt>
                  <dd>{ago(Date.now() - lastOkAt)}</dd>
                </div>
                <div className="meta-cell">
                  <dt>Pipeline</dt>
                  <dd>{snapshot.serverMs ?? '—'} ms</dd>
                </div>
              </dl>

              <p className="note">
                Arrival times are estimates over the campus road graph, not straight-line guesses.
                The window widens when a fix is old, accuracy is poor, or a cart is far away.{' '}
                <a href="/status">System status</a> · Map data © OpenStreetMap contributors, tiles by CARTO.
              </p>
            </>
          )}
        </div>
      </section>

      {picker && (
        <StopPicker
          title={picker === 'origin' ? 'Which stop are you at?' : 'Where are you going?'}
          stops={stops}
          etas={snapshot?.etas}
          selected={picker === 'origin' ? stopId : destId}
          userPos={userPos}
          onPick={(id) => (picker === 'origin' ? onSelectStop(id) : setDestId(id))}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}
