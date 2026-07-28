'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Close } from './Icons';

function fmt(seconds) {
  if (seconds == null) return null;
  if (seconds < 45) return 'now';
  const m = Math.round(seconds / 60);
  return `${m} min`;
}

export default function StopPicker({ title, stops, etas, selected, userPos, onPick, onClose }) {
  const [q, setQ] = useState('');
  const inputRef = useRef(null);
  const cardRef = useRef(null);

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 120);
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey); };
  }, [onClose]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const withMeta = stops.map((s) => {
      const next = etas?.[s.id]?.[0] ?? null;
      const walk = userPos
        ? Math.hypot((s.lat - userPos.lat) * 111132, (s.lng - userPos.lng) * 97900)
        : null;
      return { ...s, next, walk };
    });
    const filtered = needle
      ? withMeta.filter((s) =>
          s.name.toLowerCase().includes(needle) || (s.hint || '').toLowerCase().includes(needle))
      : withMeta;
    if (userPos) return filtered.sort((a, b) => (a.walk ?? 1e9) - (b.walk ?? 1e9));
    return filtered.sort((a, b) => {
      if ((a.kind === 'hub') !== (b.kind === 'hub')) return a.kind === 'hub' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [q, stops, etas, userPos]);

  return (
    <div className="picker" onMouseDown={(e) => { if (!cardRef.current?.contains(e.target)) onClose(); }}>
      <div className="picker-card" ref={cardRef} role="dialog" aria-modal="true" aria-label={title}>
        <div className="picker-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Close /></button>
        </div>
        <div className="search">
          <Search style={{ color: 'var(--text-3)' }} />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search stops"
            aria-label="Search stops"
            enterKeyHint="done"
          />
        </div>
        <div className="picker-list">
          {userPos && !q && <div className="group-label">Nearest to you</div>}
          {rows.length === 0 && (
            <div style={{ padding: '26px 14px', color: 'var(--text-3)', fontSize: 14 }}>
              No stop matches “{q}”. Try a building name, or clear the search to see all {stops.length}.
            </div>
          )}
          {rows.map((s) => (
            <button
              key={s.id}
              className="picker-item"
              aria-selected={s.id === selected}
              onClick={() => { onPick(s.id); onClose(); }}
            >
              <div className="nm">
                <b>{s.name}</b>
                <span>
                  {s.walk != null ? `${Math.round(s.walk)} m away · ` : ''}
                  {s.hint}
                </span>
              </div>
              {s.next
                ? <div className="eta">{fmt(s.next.seconds)}</div>
                : <div className="eta none">no cart</div>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
