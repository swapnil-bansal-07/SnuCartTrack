import { NextResponse } from 'next/server';
import { getNetwork } from '@/lib/network';

export async function GET() {
  const net = await getNetwork();
  
  return NextResponse.json({
    version: net.version,
    ways: net.ways
  }, {
    headers: {
      'Cache-Control': 'no-store'
    }
  });
}
