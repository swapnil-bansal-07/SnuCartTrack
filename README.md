# SNU CartTrack

Live positions and honest arrival times for every golf cart on the Shiv Nadar
University campus. One question, answered well: **do I wait, or do I walk?**

---

## 1. What changed after rethinking the brief

The original spec asked for a WebSocket fleet-tracking platform on
Postgres + PostGIS + Redis with an Express ingress. That is a correct
architecture — for a system with thousands of vehicles. For **8–30 carts on a
286-acre campus** it is roughly two orders of magnitude of infrastructure for
the problem. Five decisions were reversed, each for a reason that survives
scrutiny.

### 1.1 Polling beat WebSockets, MQTT and gRPC for the read path

| Option | Verdict |
|---|---|
| WebSocket fan-out | **Rejected.** Serverless functions cannot hold sockets; this needs a separate always-on gateway with sticky sessions, heartbeats, reconnect/backoff, and a resume protocol. All of that complexity exists to push ~2 KB every 2 s. |
| SSE | **Kept as an opt-in, not the default.** `GET /api/stream` is implemented. On serverless each open stream pins a function instance for its whole life — an idle student with a tab open costs the same as an active one. Flip `NEXT_PUBLIC_TRANSPORT=sse` the day this runs on a container. |
| MQTT | **Right for the device→server leg, wrong for browsers.** Needs a broker and MQTT-over-WebSocket in the client. Revisit at 30+ carts on cellular. |
| gRPC streaming | **Rejected.** gRPC-Web needs a proxy, and nothing here needs protobuf's wire efficiency. |
| **HTTP polling + edge cache + dead reckoning** | **Chosen.** |

The mechanism that makes polling win: `Cache-Control: public, s-maxage=1,
stale-while-revalidate=8`. A thousand students polling every 2 s collapse at
Vercel's edge into roughly **one origin request per second** — a ~500:1 fan-out
reduction a socket layer cannot match without extra machinery.

Polling's latency cost is paid back by **client-side dead reckoning**: every
cart ships the next ~260 m of its own route, and the browser advances it along
that polyline at 60 fps. Perceived latency is one frame, not one poll. Network
correction is a sub-metre nudge, invisible to the eye.

It also degrades better. A poll that fails is retried; a socket that fails
needs reconnect, resume, gap detection and duplicate suppression — four more
things to get wrong on flaky campus Wi-Fi.

### 1.2 The road network comes from OpenStreetMap, at build time

`npm run build` runs `scripts/fetch-osm.mjs`, which queries Overpass for every
drivable way inside the campus bbox and freezes the result into
`lib/generated/roads.json`.

Build-time rather than request-time gives determinism (every serverless
instance shares one identical graph, so the loops the browser draws are the
loops the ETA engine routes over), latency (a cold start never waits on a
third-party API), and failure isolation (Overpass being down cannot degrade the
product). If the import yields fewer than 6 ways or under 1500 m, the app falls
back to hand-authored geometry in `lib/campus.js` and `/api/health` reports
`degraded` rather than pretending.

Footways, steps and cycleways are excluded. Routing a cart down a staircase is
the kind of thing that destroys trust on day one.

### 1.3 Postgres + PostGIS is not in the MVP

Nothing in the live path needs it. Current positions are a hash of 30 rows with
a 15-minute TTL; the road graph is immutable per deploy; ETAs are computed, not
stored. Adding Postgres to serve 30 hot rows is cost without benefit.

`lib/store.js` is an adapter: in-memory by default, durable the moment
`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (or Vercel KV's
equivalents) are set. `/api/health` reports `durable: false` so nobody ships the
memory adapter to a real fleet by accident.

Postgres earns its place when **historical** questions start being asked —
per-segment speed profiles by hour, dwell-time analytics, incident replay. The
schema for that tier is in §7, and it is a consumer of the ingest stream, never
a dependency of the map.

### 1.4 The map is not the hero

Every campus tracker leads with a map. A map is a *lookup* interface: it makes
you find your stop, find the nearest cart, and estimate. The product is a
single **answer**, with the map as supporting evidence.

So the interface leads with a countdown for your stop and a verdict — and
answers the question students are actually asking:

> **Wait** — riding to the Dining Hall gets you there about 6 min sooner than walking.

That comparison needs no data the system doesn't already have, and no other
campus tracker does it.

### 1.5 ETAs are ranges, and they say so

An ETA that hides its own uncertainty is how transit apps lose trust. Every
estimate carries a confidence score; above 0.85 the UI shows a point value,
below it a range. The interval is **asymmetric** — carts run late far more often
than early — so it widens 0.75× upward and only 0.4× downward.

---

## 2. Architecture

```
 ┌───────────────────────┐   ┌───────────────────────┐
 │  Android phone in the │   │  LTE tracker (Teltonika│
 │  cart → /device page  │   │  FMC130, phase 2)      │
 └───────────┬───────────┘   └───────────┬───────────┘
             │  HTTPS POST, 1.5–12 s adaptive, batched
             │  offline buffer flushes on reconnect
             ▼
 ╔═══════════════════════════════════════════════════════════════╗
 ║  VERCEL EDGE — TLS, DDoS, gzip/brotli, geo-routed             ║
 ╚═══════════════════════╦═══════════════════════════════════════╝
                         │
        ┌────────────────┴─────────────────┐
        ▼                                  ▼
 ┌──────────────────┐              ┌──────────────────────────┐
 │  POST /api/gps   │              │  GET /api/snapshot       │
 │  POST /heartbeat │              │  s-maxage=1  SWR=8       │
 ├──────────────────┤              ├──────────────────────────┤
 │ rate limit       │              │ read live fixes          │
 │ device auth      │              │ + synthetic fleet        │
 │ schema validate  │              │ snap → match → classify  │
 │ geofence         │              │ project 260 m of path    │
 │ speed sanity     │              │ ETA table (top 3/stop)   │
 │ teleport check   │              └────────────┬─────────────┘
 └────────┬─────────┘                           │
          │                                     │
          ▼                                     ▼
 ┌────────────────────────┐        ┌────────────────────────────┐
 │  STORE  (lib/store.js) │◄───────┤  ROAD GRAPH (per instance) │
 │  memory | Upstash KV   │        │  junction-split edges      │
 │  HSET live, LPUSH hist │        │  A* + turn penalties       │
 │  TTL 900 s             │        │  heading-gated snapping    │
 └────────────────────────┘        │  3 closed service loops    │
          │                        └────────────────────────────┘
          │ (phase 2, async)                    ▲
          ▼                                     │ frozen at build time
 ┌────────────────────────┐        ┌────────────────────────────┐
 │  Postgres + PostGIS    │        │  Overpass → roads.json     │
 │  history, speed        │        │  fallback: lib/campus.js   │
 │  profiles, analytics   │        └────────────────────────────┘
 └────────────────────────┘
                         │
                         ▼
 ┌───────────────────────────────────────────────────────────────┐
 │  BROWSER — Next.js App Router                                 │
 │  poll 2 s (30 s hidden, exp. backoff on failure)              │
 │  clock-skew EWMA · dead reckoning at 60 fps                   │
 │  MapLibre GL + CARTO vector basemap (no API key)              │
 └───────────────────────────────────────────────────────────────┘
```

Every service is stateless. The only per-instance state is the immutable road
graph, which is derived from the deployment artifact — so scaling out is
`n × identical`, and no sticky sessions, no leader election, no coordination.

---

## 3. The ETA engine

Straight-line distance ÷ current speed is rejected outright. It is wrong by
40–70 % on a campus with a ring road, and it returns `Infinity` every time a
cart is stopped at a stop — precisely when students are looking.

**Pipeline, per cart per stop:**

1. **Snap to road.** Nearest-edge snapping alone fails on parallel lanes 12 m
   apart under 8 m GPS error, so candidate edges are scored by
   `lateral_offset + (heading_disagreement / 90°) × 20 m`. A cart heading north
   is on the northbound lane.
2. **Match to a service loop.** A device that declares its loop is believed; an
   unlabelled device is matched against all loops with the same heading gate.
   *(Matching a labelled cart to the nearest loop is what produced negative
   ETAs in the first build — a Residence cart's position read against the
   Academic loop's stop order.)*
3. **Distance.** Along the loop when the stop is on it — cheap, ordered, and it
   knows which stops fall in between. Otherwise A* over the road graph with
   time as the cost function, 4 s per 90° of turn, and a 22 s U-turn penalty
   waived below 0.9 m/s.
4. **Speed.** `0.3 × observed + 0.7 × prior(3.55 m/s)`, clamped to 2.0–5.4 m/s.
   Never the instantaneous value — a single sample from a cart braking for a
   pedestrian is not a forecast, and a stopped cart's 0 m/s is not either.
5. **Dwell.** Explicit boarding time for every intermediate stop: 34 s at hubs
   (dining, hostels, library, gates), 22 s elsewhere.
6. **Confidence** ∈ [0,1], decaying with fix age, GPS accuracy, whether the
   route is a known loop or an A* guess, and horizon (`exp(-t/1500)`).
7. **Interval.** Asymmetric, widened by `1 − confidence`.

### How this gets better over time

The seams are already cut:

- `effectiveSpeed()` takes a prior. Replace the constant with a lookup keyed by
  `(edge_id, hour_of_week)` populated by a nightly job over `location_history`,
  and the model learns that the Dining Hall approach is slow at 12:30.
- `dwellFor()` is a per-stop constant. Replace with observed median dwell per
  stop per hour from the same table.
- Confidence is a hand-tuned function. Once a few weeks of *actual* arrivals
  are logged, fit it: measure `|predicted − actual|` and calibrate so that a
  stated 80 % interval contains the truth 80 % of the time. That is the real
  metric — not mean error.

---

## 4. Technology choices

| Layer | Chosen | Over | Because |
|---|---|---|---|
| Framework | **Next.js 15 (App Router)** | React SPA | Route handlers and UI ship as one artifact with one deploy; SSR shell paints before MapLibre loads; `s-maxage` is first-class. An SPA needs a separate API service for zero benefit here. |
| Map | **MapLibre GL 5** | Google, Mapbox, Leaflet | BSD-licensed, no per-load billing, no key to leak, no quota to blow during exam week. GPU vector rendering keeps markers at 60 fps. Leaflet is raster-only — no bearing, no rotation, no smooth zoom. Google and Mapbox both bill per map load and constrain restyling. |
| Basemap | **CARTO Positron / Dark Matter** over OSM | raster OSM tiles | Free, keyless, high-DPI vector, and a dark theme that was *designed* rather than inverted. OSM's own tile servers forbid production use. |
| Backend | **Next route handlers** | Express, Fastify, NestJS | The whole API is 10 endpoints and one pipeline. NestJS's DI and modules are overhead at this size; Express/Fastify would mean a second deployment target. |
| Live store | **Adapter: memory → Upstash Redis** | Postgres | 30 hot rows with a TTL. See §1.3. |
| Realtime | **Polling + dead reckoning** | Socket.IO, raw WS | See §1.1. Socket.IO's fallback machinery solves a 2015 problem. |
| Hosting | **Vercel** | Railway, Render, Fly.io, AWS | The edge cache *is* the scaling strategy here; the same code on Railway would need a CDN in front to match it. Fly.io wins the day a persistent WebSocket gateway is needed. |

---

## 5. GPS hardware

**Phase 1 (now): a spare Android phone per cart, running `/device`.**

Not a compromise — the correct call for a pilot. Per cart it costs ₹0 in
hardware if phones exist, ~₹6,000 if not. It gives an assisted-GNSS fix
(3–8 m under campus tree cover, better than a bare NEO-6M), a screen for the
driver, an existing power path from the cart's 12 V socket, and OTA updates
that are a page refresh. It needs no SIM procurement, no enclosure, no firmware
toolchain, and no waiting on customs.

Rejected for phase 1:

- **ESP32 + NEO-6M** — ₹900, but 2.5 m CEP in the open collapses under canopy,
  1 Hz max, no LTE without another module, and you own the firmware. Fine as a
  student project, wrong for a service students depend on.
- **ESP32 + NEO-M8N** — better multi-GNSS receiver, same integration and
  maintenance burden.
- **Trackimo / consumer trackers** — subscription-locked, closed protocols,
  poor or absent push APIs.
- **Digital Matter Oyster** — excellent battery-powered asset tracker, wrong
  shape: it is built for multi-day reporting intervals, not 1 Hz.

**Phase 2 (once the service is load-bearing): Teltonika FMC130.**

Hardwired to the cart's 12 V supply with an internal backup battery, CAT-1 LTE
with 2G fallback (which matters on the Dadri side of campus), configurable
1 Hz reporting, ignition detection so a parked cart genuinely idles, an
accelerometer for movement detection, and — decisively — an **open, documented
protocol** with a first-class Traccar decoder. Queclink GV-series is a fair
alternative; the FMC130 wins on India availability and Traccar support depth.

Bridge path: run Traccar as a protocol decoder and have it forward to
`POST /api/gps`. No change to this codebase.

---

## 6. API

Base: `https://<deployment>/api`

| Method | Path | Purpose |
|---|---|---|
| GET | `/snapshot` | **The hot path.** Whole world in one response: carts, projected paths, ETA table, health. `s-maxage=1, SWR=8`. |
| GET | `/carts?state=&loop=` | Filtered fleet. |
| GET | `/carts/:id` | One cart plus its ETA to every stop. |
| GET | `/stops` | Stop catalogue with snap offsets and serving loops. |
| GET | `/eta?stop=&limit=` | Arrivals for one stop, or all stops. |
| GET | `/route?cart=&stop=` or `?from=lng,lat&to=lng,lat` | Driving path over the graph. |
| GET | `/network` | Road graph, loop geometry, campus outline. Fetched once. |
| GET | `/health` | Component checks for uptime monitoring. |
| GET | `/stream` | SSE, opt-in. |
| POST | `/gps` | Ingest, single or batched. |
| POST | `/heartbeat` | Liveness for a parked cart. |

**Ingest**

```http
POST /api/gps
Content-Type: application/json
x-device-key: <per-device or shared secret>

{ "cartId": "SNU-01", "lat": 28.5233, "lng": 77.5690,
  "speed": 3.9, "heading": 142, "accuracy": 6,
  "ts": 1721800000000, "battery": 0.82 }
```

Batched form: `{ "cartId": "SNU-01", "fixes": [ … ] }`, max 60. Batching exists
because campus dead zones are real — the device buffers and flushes, and the
alternative is a history full of holes.

Status codes: `202` all accepted · `207` partial · `422` all rejected ·
`401` bad device key · `429` rate limited · `413` batch too large.

**Rejection reasons** (`errors[].code`): `outside_geofence`,
`implausible_speed` (>14 m/s), `poor_accuracy` (>60 m), `implausible_jump`
(>22 m/s implied from the previous fix — spoofing or multipath),
`clock_skew` (>5 min), `bad_coordinates`, `bad_cart_id`.

**WebSocket / SSE events** (`/api/stream`)

| Event | Payload | Frequency |
|---|---|---|
| `system:hello` | `{ seq, intervalMs, serverTime }` | on connect |
| `cart:update` | full snapshot | 2 s |
| `cart:offline` | `{ id, lastSeen, ageMs }` | on transition |
| `system:reconnect` | `{ reason, afterMs }` | before the 270 s cap |
| `system:error` | `{ message }` | on pipeline failure |

Every frame carries a monotonic `id`, so a reconnecting client can tell whether
it missed anything, and out-of-order frames are dropped (`prev.t > data.t`).
The same guard runs on the polling path.

---

## 7. Data model (phase 2, Postgres + PostGIS)

Only needed once history matters. `current_position` stays in Redis.

```sql
CREATE EXTENSION postgis;

CREATE TABLE golf_cart (
  id            text PRIMARY KEY,
  label         text NOT NULL,
  loop_id       text REFERENCES service_loop(id),
  device_type   text NOT NULL,          -- 'phone' | 'fmc130'
  commissioned  date,
  active        boolean NOT NULL DEFAULT true
);

CREATE TABLE stop (
  id       text PRIMARY KEY,
  name     text NOT NULL,
  kind     text NOT NULL,               -- 'hub' | 'stop'
  geom     geography(Point,4326) NOT NULL
);
CREATE INDEX stop_geom_gix ON stop USING gist (geom);

CREATE TABLE route_segment (
  id         bigserial PRIMARY KEY,
  osm_way_id bigint,
  geom       geography(LineString,4326) NOT NULL,
  length_m   double precision NOT NULL,
  speed_kph  smallint NOT NULL
);
CREATE INDEX route_segment_gix ON route_segment USING gist (geom);

-- Hot table. Partitioned by day; only the last 30 days stay online.
CREATE TABLE location_history (
  cart_id    text NOT NULL,
  ts         timestamptz NOT NULL,
  geom       geography(Point,4326) NOT NULL,
  speed_mps  real, heading real, accuracy_m real,
  segment_id bigint REFERENCES route_segment(id),
  battery    real
) PARTITION BY RANGE (ts);

CREATE INDEX lh_cart_ts ON location_history (cart_id, ts DESC);
CREATE INDEX lh_geom_gix ON location_history USING gist (geom);

-- Derived nightly; this is what makes ETAs improve.
CREATE MATERIALIZED VIEW segment_speed_profile AS
SELECT segment_id,
       extract(dow  FROM ts)::int  AS dow,
       extract(hour FROM ts)::int  AS hour,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY speed_mps) AS median_mps,
       count(*) AS samples
FROM location_history
WHERE speed_mps > 0.5 AND segment_id IS NOT NULL
GROUP BY 1,2,3;
```

**Retention.** `location_history` at 8 carts × 1 Hz × 16 h/day ≈ 460 k rows/day.
Daily partitions, 30 days online, `DETACH` + archive to object storage beyond
that. Aggregates (`segment_speed_profile`) are permanent and tiny.

**Why partitioning, not `DELETE`.** Dropping a partition is O(1) and takes no
locks; a nightly `DELETE FROM … WHERE ts < now() - 30 days` on half a million
rows bloats the table and fights autovacuum.

---

## 8. Performance

| Target | Status |
|---|---|
| Map load < 1 s | First Load JS **111 kB**; MapLibre is dynamically imported so it is not in the critical path. SSR shell + font preconnect paint before tiles. |
| Realtime latency < 300 ms | Perceived latency is one frame — dead reckoning runs at 60 fps between polls. Wire freshness is ≤ 2 s + ≤ 1 s edge cache. |
| GPS ingestion < 100 ms | Validate + one Redis pipeline. Measured 15–40 ms locally. |
| ETA refresh < 2 s | Recomputed every snapshot; countdown ticks every 500 ms client-side. |
| Reconnect < 2 s | No socket to reconnect. A failed poll retries on the next tick; visibility/online/focus events force an immediate refetch. |
| 60 fps | Markers are transform-only DOM updates; no React re-render in the animation loop. |

Other measures in place: adaptive polling (2 s visible → 30 s hidden →
exponential backoff to 20 s on failure), `AbortController` on every in-flight
request, reference data fetched once and cached for an hour, `path` capped at
260 m per cart, coordinates rounded to 6 dp (≈ 11 cm), ETA table capped at
3 carts per stop. Snapshot is ~9 KB raw, ~2.2 KB over the wire.

---

## 9. Security checklist

- [x] HTTPS everywhere, HSTS via platform
- [x] Input validation on every field with explicit rejection codes
- [x] **Geofence** — fixes outside campus + 600 m are discarded
- [x] **Physical-plausibility check** — >22 m/s implied movement is rejected as spoofing or multipath
- [x] Speed and accuracy sanity bounds
- [x] Clock-skew rejection, future timestamps clamped
- [x] Device auth via `x-device-key`, constant-time comparison, per-device or shared (`DEVICE_KEYS` / `INGEST_KEY`)
- [x] Token-bucket rate limiting per cart id and IP
- [x] `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`
- [x] No secrets in the client bundle; no map API key exists to leak
- [x] Read endpoints are anonymous by design — cart positions on a campus are not sensitive, and forcing login would kill adoption
- [ ] Rotate device keys quarterly (operational)
- [ ] Sentry or equivalent for error tracking (one env var)
- [ ] Uptime monitor pointed at `/api/health` (`status !== "ok"` → page)

**Deliberately out of scope:** JWT, user accounts, CORS allow-lists. There is
no user data and no write path a browser should reach. Adding auth would be
security theatre that costs adoption.

---

## 10. Running it

```bash
npm install
npm run sync:osm     # import the real campus road network (optional, run by build)
npm run dev
```

| Variable | Effect |
|---|---|
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | Durable, multi-instance live positions. Without these the store is per-instance memory and `/api/health` says so. |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` | Same, using Vercel KV names. |
| `INGEST_KEY` | Single shared device secret. |
| `DEVICE_KEYS` | JSON map, e.g. `{"SNU-01":"k_live_…"}`. Preferred. |
| `NEXT_PUBLIC_TRANSPORT=sse` | Switch the client to Server-Sent Events. |

**Connecting a real cart:** open `/device` on a phone in the cart, enter its id,
tap start. That cart switches from synthetic to live telemetry on the next
snapshot — no restart, no config.

---

## 11. Roadmap

| Phase | Work | Exit criterion |
|---|---|---|
| **0 — done** | Road graph, ETA engine, ingest, map, device page, health | Deployed and usable |
| **1 — one week** | Walk the campus with `/device`, record true stop coordinates, verify the OSM import against reality, fix the loop definitions with the transport office | Stop positions within 5 m; loops match what drivers actually drive |
| **2 — two weeks** | Provision Upstash, set `DEVICE_KEYS`, phones in 3 carts, uptime monitor | `mode: "live"`, `durable: true`, `status: "ok"` |
| **3 — one month** | Postgres + PostGIS history, nightly `segment_speed_profile`, swap the speed prior | Median ETA error < 45 s at a 5-minute horizon |
| **4** | Confidence calibration against logged arrivals; PWA install + offline shell | Stated 80 % intervals contain the truth 80 % of the time |
| **5** | FMC130 hardware via Traccar; per-cart occupancy if the transport office wants it | 30-day device uptime > 99 % |

---

## 12. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| OSM coverage of SNU is thin, so routing runs on approximate geometry | **High** | Detected automatically (`< 6 ways` or `< 1500 m` → fallback), surfaced in `/api/health` and in the UI. Fix is a survey walk with `/device`, then contribute the traces back to OSM — which improves the source for everyone. |
| Stop coordinates in `lib/campus.js` are ~50 m estimates | **High** | Flagged in code and in the UI. Phase 1 exists specifically to fix this. Stops snap to whatever network loads, so errors stay bounded. |
| Phone batteries die mid-shift | Medium | Hardwire to the cart's 12 V socket; adaptive cadence drops to a 12 s heartbeat when parked; battery level is reported and visible in the fleet list. |
| Campus Wi-Fi dead zones | Medium | Device buffers to `localStorage` and flushes on reconnect; `offline` state is shown rather than a stale position pretending to be current. |
| Drivers deviate from the published loop | Medium | Loop matching is heading-gated and falls back to A* over the raw graph with reduced confidence — the ETA degrades honestly instead of lying. |
| In-memory store silently used in production | Low | `/api/health` reports `durable: false` and `status: degraded`. |
| Students trust an ETA more than it deserves | Medium | Confidence-widened ranges instead of false precision; "no cart en route" says exactly that rather than showing a stale number. |

---

## 13. Future enhancements

Ordered by value per unit of work, and deliberately *not* the MVP:

1. **PWA install + offline shell** — the app opens instantly from the home screen and shows the last known state with an explicit staleness label.
2. **Historical speed profiles** — the single biggest ETA accuracy win available.
3. **Arrival notifications** — Web Push at T-2 minutes for your saved stop.
4. **Occupancy** — only if the transport office asks; a driver-side "full" toggle is worth more than a sensor.
5. **Accessibility routing** — step-free paths for anyone who needs them; the graph already supports edge attributes.
6. **Public GTFS-RT feed** — makes the fleet visible in third-party transit apps for free.

---

*Map data © OpenStreetMap contributors. Basemap tiles by CARTO. Built with
Next.js and MapLibre GL.*

