export default function NotFound() {
  return (
    <main className="page">
      <a className="wordmark" href="/">
        <span className="snu">SNU</span><span className="name">Cart<em>Track</em></span>
      </a>
      <h1>That stop isn&apos;t on the route</h1>
      <p>
        The page you asked for does not exist. The live map is the only place you need — pick your
        stop there and it will remember it next time.
      </p>
      <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
        <a className="btn" href="/">Open the live map</a>
        <a className="btn ghost" href="/status">System status</a>
      </div>
    </main>
  );
}
