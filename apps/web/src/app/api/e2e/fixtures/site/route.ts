// ─── Fixture de site para testes — Fase 9 ──────────────────────────
// Serve as páginas HTML falsas da biblioteca de sites (ecommerce ou
// empresa) para o e2e exercitar analyzer e guard SSRF sem rede externa.
// Só existe com E2E_FIXTURES=1 (nunca em produção) e só é alcançável
// pelo guard quando SITE_FETCH_ALLOWED_HOSTS inclui o host local.

import { NextRequest, NextResponse } from 'next/server';

import { COMPANY_FIXTURE_HTML, ECOMMERCE_FIXTURE_HTML } from '@/lib/sites/fixtures/ecommerce';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (process.env.E2E_FIXTURES !== '1') {
    return new NextResponse('Not found', { status: 404 });
  }
  const type = request.nextUrl.searchParams.get('type');
  const html = type === 'company' ? COMPANY_FIXTURE_HTML : ECOMMERCE_FIXTURE_HTML;
  return new NextResponse(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
