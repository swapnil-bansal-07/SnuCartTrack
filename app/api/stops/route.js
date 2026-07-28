import { getNetwork } from '@/lib/network';
import { ok, REFERENCE_CACHE } from '@/lib/http';
import { round6 } from '@/lib/geo';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const net = await getNetwork();
  return ok({
    count: net.stops.length,
    stops: net.stops.map((s) => ({
      id: s.id, name: s.name, kind: s.kind, hint: s.hint,
      lat: round6(s.snapped?.lat ?? s.lat),
      lng: round6(s.snapped?.lng ?? s.lng),
      snapOffsetMetres: s.snapped ? Math.round(s.snapped.offset) : null,
      servedBy: net.loops.filter((l) => l.stops.includes(s.id)).map((l) => l.id)
    }))
  }, { cache: REFERENCE_CACHE });
}
