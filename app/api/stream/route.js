import { buildSnapshot } from '@/lib/pipeline';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

/**
 * GET /api/stream  -- Server-Sent Events.
 *
 * Opt-in alternative to polling, enabled with NEXT_PUBLIC_TRANSPORT=sse.
 * Polling is the default because on a serverless platform every open stream
 * pins a function instance for its whole life, and an idle student with the
 * tab open costs the same as one actively watching. Kept here because the
 * moment this runs on a long-lived container, SSE becomes the better choice
 * and it is a one-line switch.
 *
 * Events carry a monotonic id so a reconnecting client can tell whether it
 * missed anything, and stale frames arriving out of order are discarded.
 */
export async function GET(request) {
  const encoder = new TextEncoder();
  let seq = 0;
  let timer = null;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event, data) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`id: ${++seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch { closed = true; }
      };

      send('system:hello', { seq: 0, intervalMs: 2000, serverTime: Date.now() });

      const tick = async () => {
        if (closed) return;
        try {
          const snap = await buildSnapshot(Date.now());
          send('cart:update', snap);
          for (const c of snap.carts) {
            if (c.state === 'offline') send('cart:offline', { id: c.id, lastSeen: c.ts, ageMs: c.ageMs });
          }
        } catch (e) {
          send('system:error', { message: String(e?.message || e) });
        }
      };

      await tick();
      timer = setInterval(tick, 2000);

      // Hard stop before the platform kills us, so the client reconnects on
      // our terms rather than seeing a truncated stream.
      setTimeout(() => {
        send('system:reconnect', { reason: 'max_duration', afterMs: 0 });
        closed = true;
        clearInterval(timer);
        try { controller.close(); } catch {}
      }, 270000);

      request.signal?.addEventListener('abort', () => {
        closed = true;
        clearInterval(timer);
        try { controller.close(); } catch {}
      });
    },
    cancel() {
      closed = true;
      if (timer) clearInterval(timer);
    }
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    }
  });
}
