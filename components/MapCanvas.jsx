'use client';

import { useEffect, useRef, useState } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import { deadReckon } from '@/hooks/useFleet';

// MapLibre GL, not Google or Mapbox.
//
// It is BSD-licensed with no per-load billing, renders vector tiles on the GPU
// so 8 markers at 60 fps costs nothing, and -- the deciding factor -- it lets
// us restyle every layer to match the product instead of bolting our UI onto
// someone else's cartography. Basemap is CARTO's free Positron / Dark Matter
// vector styles over OpenStreetMap data: no API key to leak, no quota to blow
// during exam week, and a dark theme that was designed rather than inverted.

const STYLES = {
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json'
};

const SNAP_METRES = 25;
const EASE = 0.34;

function angleLerp(a, b, k) {
  let d = ((b - a + 540) % 360) - 180;
  return (a + d * k + 360) % 360;
}

export default function MapCanvas({
  theme, reference, snapshot, serverNow,
  selectedStop, targetCartId, focusCartId,
  onSelectStop, onMapReady
}) {
  const holder = useRef(null);
  const mapRef = useRef(null);
  const glRef = useRef(null);
  const cartMarkers = useRef(new Map());
  const stopMarkers = useRef(new Map());
  const userMarker = useRef(null);
  const rafRef = useRef(0);
  const dataRef = useRef({ snapshot: null, reference: null, selectedStop: null, targetCartId: null });
  const readyRef = useRef(false);

  // Editor State
  const [flyInput, setFlyInput] = useState('');
  const [editorSelectedId, setEditorSelectedId] = useState(null);
  const [updateTrigger, setUpdateTrigger] = useState(0);
  const forceUpdate = () => setUpdateTrigger(v => v + 1);

  const showEditor =
    process.env.NEXT_PUBLIC_EDITOR === '1' ||
    (typeof window !== 'undefined' &&
     new URLSearchParams(window.location.search).get('admin') === 'true');

  dataRef.current = { snapshot, reference, selectedStop, targetCartId, serverNow, theme };

  // --- init ---------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const maplibregl = (await import('maplibre-gl')).default;
      if (cancelled || !holder.current || mapRef.current) return;
      glRef.current = maplibregl;

      const map = new maplibregl.Map({
        container: holder.current,
        style: STYLES[theme] || STYLES.dark,
        center: [77.569, 28.5233],
        zoom: 15.2,
        minZoom: 13,
        maxZoom: 19,
        pitch: 0,
        attributionControl: { compact: true },
        dragRotate: true,
        cooperativeGestures: false,
        fadeDuration: 120
      });
      mapRef.current = map;

      const ro = new ResizeObserver(() => {
        map.resize();
      });
      if (holder.current) ro.observe(holder.current);
      map.__ro = ro;

      const onWinResize = () => map.resize();
      window.addEventListener('resize', onWinResize);
      map.__onWinResize = onWinResize;

      map.touchZoomRotate.enableRotation();
      map.on('load', () => {
        readyRef.current = true;
        map.resize();
        paintStatic();
        onMapReady?.({
          zoomIn: () => map.zoomIn({ duration: 240 }),
          zoomOut: () => map.zoomOut({ duration: 240 }),
          resetNorth: () => map.easeTo({ bearing: 0, pitch: 0, duration: 380 }),
          flyToStop: (stop) => map.easeTo({ center: [stop.lng, stop.lat], zoom: Math.max(16.4, map.getZoom()), duration: 620 }),
          flyToCart: (lng, lat) => map.easeTo({ center: [lng, lat], zoom: Math.max(16.6, map.getZoom()), duration: 620 }),
          locate: locate,
          fitCampus: fitCampus
        });
      });
      // Re-apply our layers whenever the basemap style is swapped.
      map.on('styledata', () => { if (readyRef.current) paintStatic(); });

      // Admin tool: Shift+Click to copy coordinates
      map.on('click', (e) => {
        if (e.originalEvent.shiftKey && window.location.search.includes('admin=true')) {
          const text = `${e.lngLat.lat.toFixed(6)}, ${e.lngLat.lng.toFixed(6)}`;
          navigator.clipboard.writeText(text).catch(()=>{});
          alert(`Copied: ${text}\nNow you can paste this into lib/campus.js`);
        }
      });
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      if (mapRef.current?.__ro) mapRef.current.__ro.disconnect();
      if (mapRef.current?.__onWinResize) window.removeEventListener('resize', mapRef.current.__onWinResize);
      cartMarkers.current.forEach((m) => m.marker.remove());
      cartMarkers.current.clear();
      stopMarkers.current.forEach((m) => m.remove());
      stopMarkers.current.clear();
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- theme swap ---------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    map.setStyle(STYLES[theme] || STYLES.dark, { diff: false });
    // setStyle with diff:false nukes ALL sources & layers.
    // We must wait until MapLibre is completely done loading the new
    // style + tiles before we can re-add our custom layers.
    // 'idle' is the safest event — it fires after style load AND after
    // all tiles are rendered, and works across all MapLibre versions.
    const repaint = () => {
      paintStatic();
    };
    map.once('idle', repaint);
    return () => map.off('idle', repaint);
  }, [theme]);

  // --- static geometry ----------------------------------------------------
  function paintStatic() {
    const map = mapRef.current;
    const ref = dataRef.current.reference;
    const currentTheme = dataRef.current.theme || 'dark';
    if (!map || !ref || ref.error) return;
    // If style hasn't loaded yet, defer until map goes idle.
    if (!map.isStyleLoaded()) {
      map.once('idle', () => paintStatic());
      return;
    }

    const put = (id, data) => {
      const src = map.getSource(id);
      if (src) src.setData(data);
      else map.addSource(id, { type: 'geojson', data });
    };

    if (ref.boundary?.length) {
      put('campus', {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [ref.boundary] },
        properties: {}
      });
      if (!map.getLayer('campus-fill')) {
        map.addLayer({
          id: 'campus-fill', type: 'fill', source: 'campus',
          paint: { 'fill-color': currentTheme === 'dark' ? '#7f8b9c' : '#6d7f6a', 'fill-opacity': 0.05 }
        });
      }
      if (!map.getLayer('campus-line')) {
        map.addLayer({
          id: 'campus-line', type: 'line', source: 'campus',
          paint: {
            'line-color': currentTheme === 'dark' ? '#8a95a4' : '#5d6b58',
            'line-width': 1.2, 'line-opacity': 0.42, 'line-dasharray': [3, 3]
          }
        });
      }
    }

    if (ref.loops?.length) {
      put('loops', {
        type: 'FeatureCollection',
        features: ref.loops.map((l) => ({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: l.coords },
          properties: { color: l.color, id: l.id }
        }))
      });
      if (!map.getLayer('loops-casing')) {
        map.addLayer({
          id: 'loops-casing', type: 'line', source: 'loops',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': currentTheme === 'dark' ? '#05080d' : '#ffffff',
            'line-width': ['interpolate', ['linear'], ['zoom'], 14, 4, 18, 9],
            'line-opacity': 0.55
          }
        });
      }
      if (!map.getLayer('loops-line')) {
        map.addLayer({
          id: 'loops-line', type: 'line', source: 'loops',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': ['get', 'color'],
            'line-width': ['interpolate', ['linear'], ['zoom'], 14, 1.6, 18, 4],
            'line-opacity': 0.5
          }
        });
      }
    }

    put('approach', { type: 'FeatureCollection', features: [] });
    if (!map.getLayer('approach-line')) {
      map.addLayer({
        id: 'approach-line', type: 'line', source: 'approach',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#FFB020',
          'line-width': ['interpolate', ['linear'], ['zoom'], 14, 3, 18, 7],
          'line-opacity': 0.95
        }
      });
    }

    syncStops();
    fitCampus(true);
  }

  function fitCampus(onlyOnce = false) {
    const map = mapRef.current;
    const ref = dataRef.current.reference;
    if (!map || !ref?.boundary?.length) return;
    if (onlyOnce && map.__fitted) return;
    map.__fitted = true;
    let minX = 180, minY = 90, maxX = -180, maxY = -90;
    for (const c of ref.boundary) {
      minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]);
      minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]);
    }
    const isWide = window.innerWidth > 860;
    map.fitBounds([[minX, minY], [maxX, maxY]], {
      padding: isWide
        ? { top: 80, bottom: 60, left: 430, right: 70 }
        : { top: 80, bottom: 240, left: 34, right: 34 },
      duration: onlyOnce ? 0 : 700
    });
  }

  // --- stop markers -------------------------------------------------------
  function syncStops() {
    const map = mapRef.current;
    const gl = glRef.current;
    const ref = dataRef.current.reference;
    if (!map || !gl || !ref?.stops) return;

    for (const stop of ref.stops) {
      if (stopMarkers.current.has(stop.id)) continue;
      const wrap = document.createElement('div');
      wrap.className = 'stop-wrap';
      wrap.setAttribute('role', 'button');
      wrap.setAttribute('tabindex', '0');
      wrap.setAttribute('aria-label', `Select ${stop.name}`);
      const dot = document.createElement('div');
      dot.className = `stop-marker${stop.kind === 'hub' ? ' is-hub' : ''}`;
      const label = document.createElement('div');
      label.className = 'stop-label';
      label.textContent = stop.name;
      wrap.append(dot, label);
      const activate = (e) => { 
        e.stopPropagation(); 
        onSelectStop?.(stop.id); 
        setEditorSelectedId(stop.id);
      };
      wrap.addEventListener('click', activate);
      wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') activate(e); });
      if (showEditor) {
        wrap.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          const newName = prompt('Enter new name for stop:', stop.name);
          if (newName && newName.trim()) {
            stop.name = newName.trim();
            label.textContent = stop.name;
          }
        });
      }
      const marker = new gl.Marker({ element: wrap, anchor: 'center', draggable: showEditor })
        .setLngLat([stop.lng, stop.lat])
        .addTo(map);
        
      marker.on('dragend', () => {
        const pos = marker.getLngLat();
        stop.lat = pos.lat;
        stop.lng = pos.lng;
        forceUpdate();
      });
      stopMarkers.current.set(stop.id, marker);
    }
    highlightStop();
  }

  function highlightStop() {
    const sel = dataRef.current.selectedStop;
    stopMarkers.current.forEach((marker, id) => {
      const dot = marker.getElement().querySelector('.stop-marker');
      if (dot) dot.classList.toggle('is-active', id === sel);
    });
  }

  useEffect(() => { syncStops(); highlightStop(); }, [reference, selectedStop]);

  // --- cart markers + animation loop --------------------------------------
  useEffect(() => {
    const gl = glRef.current;
    const map = mapRef.current;
    if (!gl || !map) return;
    const snap = snapshot;
    if (!snap) return;

    const seen = new Set();
    for (const cart of snap.carts) {
      seen.add(cart.id);
      let entry = cartMarkers.current.get(cart.id);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'cart-marker';
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.innerHTML =
          '<div class="halo"></div><div class="nose"></div><div class="body"><span></span></div>';
        el.querySelector('.body span').textContent = cart.id.replace(/^\D+/, '');
        el.title = `${cart.label}`;
        const marker = new gl.Marker({ element: el, anchor: 'center' })
          .setLngLat([cart.lng, cart.lat])
          .addTo(map);
        entry = {
          marker, el,
          nose: el.querySelector('.nose'),
          render: { lng: cart.lng, lat: cart.lat, heading: cart.heading },
          state: ''
        };
        cartMarkers.current.set(cart.id, entry);
      }
      if (entry.state !== cart.state) {
        entry.el.className = `cart-marker is-${cart.state}`;
        entry.state = cart.state;
      }
      entry.el.classList.toggle('is-target', cart.id === dataRef.current.targetCartId);
    }
    for (const [id, entry] of cartMarkers.current) {
      if (!seen.has(id)) { entry.marker.remove(); cartMarkers.current.delete(id); }
    }
  }, [snapshot, targetCartId]);

  useEffect(() => {
    const reduce = typeof window !== 'undefined'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const frame = () => {
      const { snapshot: snap, serverNow: sn } = dataRef.current;
      const map = mapRef.current;
      if (map && snap) {
        const now = sn ? sn() : Date.now();
        for (const cart of snap.carts) {
          const entry = cartMarkers.current.get(cart.id);
          if (!entry) continue;
          const t = deadReckon(cart, now);
          const r = entry.render;
          const dLat = (t.lat - r.lat) * 111132;
          const dLng = (t.lng - r.lng) * 97900;
          const gap = Math.hypot(dLat, dLng);
          const k = reduce ? 1 : gap > SNAP_METRES ? 1 : EASE;
          r.lng += (t.lng - r.lng) * k;
          r.lat += (t.lat - r.lat) * k;
          r.heading = angleLerp(r.heading, t.heading, k);
          entry.marker.setLngLat([r.lng, r.lat]);
          if (entry.nose) {
            entry.nose.style.transform = `rotate(${r.heading - (map.getBearing() || 0)}deg)`;
          }
        }
        paintApproach(now);
      }
      rafRef.current = requestAnimationFrame(frame);
    };
    rafRef.current = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafRef.current);
  }, []);

  /** The amber line: exactly the tarmac the arriving cart still has to cover. */
  function paintApproach(now) {
    const map = mapRef.current;
    const { snapshot: snap, reference: ref, selectedStop: stopId, targetCartId: cartId } = dataRef.current;
    const src = map?.getSource?.('approach');
    if (!src) return;
    if (!snap || !ref?.loops || !stopId || !cartId) { src.setData({ type: 'FeatureCollection', features: [] }); return; }

    const cart = snap.carts.find((c) => c.id === cartId);
    const loop = cart && ref.loops.find((l) => l.id === cart.loopId);
    const target = loop?.stopAt?.find((s) => s.id === stopId);
    if (!cart || !loop || !target || cart.distAlong == null) {
      // Not on a shared loop: fall back to the cart's own projected path.
      const coords = cart?.path && cart.path.length > 1 ? cart.path : null;
      src.setData(coords
        ? { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} }
        : { type: 'FeatureCollection', features: [] });
      return;
    }

    const cum = loopCum(loop);
    const total = cum[cum.length - 1];
    const advanced = deadReckon(cart, now).advanced;
    const start = ((cart.distAlong + advanced) % total + total) % total;
    const end = target.dist;
    const coords = sliceCyclic(loop.coords, cum, start, end);
    src.setData(coords.length > 1
      ? { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} }
      : { type: 'FeatureCollection', features: [] });
  }

  function loopCum(loop) {
    if (loop.__cum) return loop.__cum;
    const cum = [0];
    let total = 0;
    for (let i = 1; i < loop.coords.length; i++) {
      const dLat = (loop.coords[i][1] - loop.coords[i - 1][1]) * 111132;
      const dLng = (loop.coords[i][0] - loop.coords[i - 1][0]) * 97900;
      total += Math.hypot(dLat, dLng);
      cum.push(total);
    }
    Object.defineProperty(loop, '__cum', { value: cum, enumerable: false });
    return cum;
  }

  function pointAt(coords, cum, d) {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const span = cum[i] - cum[i - 1] || 1;
    const f = (d - cum[i - 1]) / span;
    const a = coords[i - 1], b = coords[i];
    return { pt: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], index: i };
  }

  function sliceCyclic(coords, cum, start, end) {
    const total = cum[cum.length - 1];
    const s = ((start % total) + total) % total;
    const e = ((end % total) + total) % total;
    const out = [];
    const push = (from, to) => {
      const a = pointAt(coords, cum, from);
      out.push(a.pt);
      for (let i = a.index; i < coords.length && cum[i] < to; i++) out.push(coords[i]);
      out.push(pointAt(coords, cum, to).pt);
    };
    if (e >= s) push(s, e);
    else { push(s, total - 0.01); push(0, e); }
    return out;
  }

  // --- geolocation --------------------------------------------------------
  function locate(onFound) {
    const map = mapRef.current;
    const gl = glRef.current;
    if (!map || !gl || !navigator.geolocation) { onFound?.(null); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (!userMarker.current) {
          const el = document.createElement('div');
          el.className = 'cart-marker is-target';
          el.innerHTML = '<div class="halo"></div><div class="body"><span>YOU</span></div>';
          el.querySelector('.body span').style.fontSize = '7px';
          userMarker.current = new gl.Marker({ element: el, anchor: 'center' }).setLngLat([longitude, latitude]).addTo(map);
        } else {
          userMarker.current.setLngLat([longitude, latitude]);
        }
        map.easeTo({ center: [longitude, latitude], zoom: Math.max(16.6, map.getZoom()), duration: 620 });
        onFound?.({ lat: latitude, lng: longitude, accuracy });
      },
      () => onFound?.(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 }
    );
  }

  const handleSave = async () => {
    if (!dataRef.current?.reference?.stops) return;
    try {
      const res = await fetch('/api/admin/stops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(dataRef.current.reference.stops)
      });
      if (res.ok) {
        alert('Saved successfully! Deleted stops were cleanly removed from loops. You can refresh the page to confirm.');
      } else {
        alert('Error saving.');
      }
    } catch {
      alert('Network error.');
    }
  };

  const handleFly = () => {
    const parts = flyInput.split(',').map(s => parseFloat(s.trim()));
    if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
      mapRef.current?.flyTo({ center: [parts[1], parts[0]], zoom: 17, duration: 1500 });
    } else {
      alert('Invalid coordinate format. Use: lat, lng');
    }
  };

  const handleAddStop = () => {
    const map = mapRef.current;
    if (!map || !dataRef.current?.reference?.stops) return;
    const center = map.getCenter();
    const newId = 'stop-' + Date.now();
    const newStop = {
      id: newId,
      name: 'New Stop',
      kind: 'stop',
      lat: center.lat,
      lng: center.lng,
      hint: ''
    };
    dataRef.current.reference.stops.push(newStop);
    syncStops(); // Re-render markers
    setEditorSelectedId(newId);
    forceUpdate();
  };

  const handleRename = () => {
    const stops = dataRef.current?.reference?.stops;
    if (!stops) return;
    const stop = stops.find(s => s.id === editorSelectedId);
    if (!stop) return;
    const newName = prompt('Enter new name:', stop.name);
    if (newName && newName.trim()) {
      stop.name = newName.trim();
      const marker = stopMarkers.current.get(stop.id);
      if (marker) {
        const label = marker.getElement().querySelector('.stop-label');
        if (label) label.textContent = stop.name;
      }
      forceUpdate();
    }
  };

  const handleDelete = () => {
    const stops = dataRef.current?.reference?.stops;
    if (!stops) return;
    const idx = stops.findIndex(s => s.id === editorSelectedId);
    if (idx !== -1) {
      if (!confirm(`Delete ${stops[idx].name}?`)) return;
      stops.splice(idx, 1);
      const marker = stopMarkers.current.get(editorSelectedId);
      if (marker) {
        marker.remove();
        stopMarkers.current.delete(editorSelectedId);
      }
      setEditorSelectedId(null);
      forceUpdate();
    }
  };

  const selectedAdminStop = dataRef.current?.reference?.stops?.find(s => s.id === editorSelectedId);

  return (
    <>
      <div className="map-wrap" ref={holder} aria-label="Campus map with live cart positions" role="application" />
      
      {/* Editor Panel */}
      {showEditor && (
        <div style={{
          position: 'absolute', top: 70, left: 20, zIndex: 9999, background: '#1c1c1e', color: '#fff',
          padding: '16px', borderRadius: '12px', boxShadow: '0 8px 24px rgba(0,0,0,0.5)', width: 320,
          display: 'flex', flexDirection: 'column', gap: '12px', border: '1px solid #333'
        }}>
          <h3 style={{ margin: 0, fontSize: 16, color: 'var(--go)' }}>Map Editor</h3>
          
          <div style={{ display: 'flex', gap: 8 }}>
            <input 
              type="text" 
              placeholder="Lat, Lng" 
              value={flyInput}
              onChange={e => setFlyInput(e.target.value)}
              style={{ flex: 1, padding: '6px 8px', borderRadius: 6, background: '#000', border: '1px solid #444', color: '#fff' }}
            />
            <button onClick={handleFly} style={{ padding: '6px 12px', background: '#333', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}>Fly</button>
          </div>

          <button onClick={handleAddStop} style={{ padding: '8px', background: '#252527', color: '#fff', border: '1px solid #444', borderRadius: 6, cursor: 'pointer' }}>
            + Add Stop at Center
          </button>

          {selectedAdminStop ? (
            <div style={{ background: '#000', padding: 12, borderRadius: 8, border: '1px solid #333' }}>
              <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>Selected Stop (Drag marker or edit coords)</div>
              <div style={{ fontWeight: 'bold', marginBottom: 8 }}>{selectedAdminStop.name}</div>
              <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                <input 
                  type="number" step="any" 
                  value={selectedAdminStop.lat} 
                  onChange={e => {
                    const val = parseFloat(e.target.value);
                    if (!isNaN(val)) {
                      selectedAdminStop.lat = val;
                      const marker = stopMarkers.current.get(selectedAdminStop.id);
                      if (marker) marker.setLngLat([selectedAdminStop.lng, val]);
                      forceUpdate();
                    }
                  }}
                  style={{ width: '50%', padding: '4px', background: '#111', border: '1px solid #444', color: '#fff', fontSize: 11, borderRadius: 4 }} 
                  placeholder="Lat"
                />
                <input 
                  type="number" step="any" 
                  value={selectedAdminStop.lng} 
                  onChange={e => {
                    const val = parseFloat(e.target.value);
                    if (!isNaN(val)) {
                      selectedAdminStop.lng = val;
                      const marker = stopMarkers.current.get(selectedAdminStop.id);
                      if (marker) marker.setLngLat([val, selectedAdminStop.lat]);
                      forceUpdate();
                    }
                  }}
                  style={{ width: '50%', padding: '4px', background: '#111', border: '1px solid #444', color: '#fff', fontSize: 11, borderRadius: 4 }} 
                  placeholder="Lng"
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={handleRename} style={{ flex: 1, padding: '6px', background: '#333', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}>Rename</button>
                <button onClick={handleDelete} style={{ flex: 1, padding: '6px', background: '#511', color: '#f55', border: 'none', borderRadius: 6, cursor: 'pointer' }}>Delete</button>
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: '#666', textAlign: 'center', padding: '12px 0' }}>Click any stop to edit</div>
          )}

          <button onClick={handleSave} style={{ padding: '10px', background: 'var(--go)', color: '#fff', border: 'none', borderRadius: 6, fontWeight: 'bold', cursor: 'pointer', marginTop: 4 }}>
            Save All Changes
          </button>
        </div>
      )}
    </>
  );
}
