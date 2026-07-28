'use client';

import { useEffect, useState } from 'react';

const LABEL = { ok: 'All systems normal', degraded: 'Running degraded', down: 'Major outage' };
const COLOR = { ok: 'var(--go)', degraded: 'var(--sodium)', down: 'var(--crimson)' };

export default function StatusPage() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        const json = await res.json();
        if (alive) { setData(json); setErr(null); }
      } catch (e) {
        if (alive) setErr(String(e?.message || e));
      }
    };
    load();
    const t = setInterval(load, 10000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  return (
    <main className="page">
      <a className="wordmark" href="/">
        <span className="snu">SNU</span><span className="name">Cart<em>Track</em></span>
      </a>

      <h1 style={{ color: data ? COLOR[data.status] : 'var(--text)' }}>
        {data ? LABEL[data.status] || data.status : err ? 'Cannot reach the API' : 'Checking…'}
      </h1>
      <p>
        Live health of the ingest pipeline, road network and fleet. This page polls every 10 seconds
        and reads the same <code>/api/health</code> endpoint an uptime monitor would.
      </p>

      {err && (
        <div className="hcard">
          <h3>Request failed</h3>
          <p style={{ margin: 0 }}>{err}. The API may be redeploying — this page retries automatically.</p>
        </div>
      )}

      {data && (
        <>
          <div className="hcard">
            <h3>Deployment</h3>
            <dl>
              <dt>status</dt><dd>{data.status}</dd>
              <dt>version</dt><dd>{data.version}</dd>
              <dt>region</dt><dd>{data.region}</dd>
              <dt>uptime</dt><dd>{data.uptimeSeconds}s</dd>
              <dt>check</dt><dd>{data.checkMs} ms</dd>
              <dt>server time</dt><dd>{data.serverTime}</dd>
            </dl>
          </div>

          {Object.entries(data.checks || {}).map(([name, check]) => (
            <div className="hcard" key={name}>
              <h3>
                <span className="state-dot" style={{ background: check.ok ? 'var(--go)' : 'var(--sodium)' }} />
                {name.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())}
              </h3>
              <dl>
                {Object.entries(check).map(([k, v]) => (
                  <div key={k} style={{ display: 'contents' }}>
                    <dt>{k}</dt>
                    <dd>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </>
      )}

      <div style={{ marginTop: 20, display: 'flex', gap: 10 }}>
        <a className="btn" href="/">Back to the map</a>
        <a className="btn ghost" href="/api/health">Raw JSON</a>
      </div>
    </main>
  );
}
