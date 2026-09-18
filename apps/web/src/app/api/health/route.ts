import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/** Liveness: o processo responde. Sem dependências externas. */
export function GET(): Response {
  return NextResponse.json({
    status: 'ok',
    service: 'smartatende-web',
    timestamp: new Date().toISOString(),
  });
}
