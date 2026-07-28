import fs from 'fs';
import path from 'path';

export async function POST(req) {
  const url = new URL(req.url);
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_ADMIN_EDIT !== '1' && url.searchParams.get('admin') !== 'true') {
    return new Response(JSON.stringify({ error: 'Admin editor disabled in production' }), { status: 404 });
  }

  try {
    const newStops = await req.json();
    
    if (!Array.isArray(newStops) || newStops.length === 0) {
      return new Response(JSON.stringify({ error: 'Invalid payload' }), { status: 400 });
    }

    const filepath = path.join(process.cwd(), 'lib', 'generated', 'stops.json');
    await fs.promises.writeFile(filepath, JSON.stringify(newStops, null, 2), 'utf8');

    return new Response(JSON.stringify({ success: true }), { status: 200 });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500 });
  }
}
