'use client';

export default function ErrorPage({ error, reset }) {
  return (
    <main className="page">
      <a className="wordmark" href="/">
        <span className="snu">SNU</span><span className="name">Cart<em>Track</em></span>
      </a>
      <h1>The map stopped loading</h1>
      <p>
        Something failed while rendering this page. Live cart positions are unaffected on the server —
        this is a problem in the browser. Try again, and if it repeats, the status page will show
        whether the pipeline itself is healthy.
      </p>
      {error?.digest && (
        <p style={{ fontFamily: 'var(--f-mono)', fontSize: 12, color: 'var(--text-3)' }}>
          reference: {error.digest}
        </p>
      )}
      <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
        <button className="btn" onClick={() => reset()}>Try again</button>
        <a className="btn ghost" href="/status">System status</a>
      </div>
    </main>
  );
}
