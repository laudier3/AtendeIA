// ─── Fixture de IMAGEM para testes — módulo de fotos (out/2026) ─────
// Serve um PNG 1x1 real por HTTP para o e2e exercitar o fluxo de foto
// POR LINK sem rede externa (o CSP de produção bloqueia http externo e o
// dev local precisa de uma imagem em http://localhost). Só existe com
// E2E_FIXTURES=1 (nunca em produção) — sem a variável, 404 (que também
// serve como caso de "link que não carrega" para o teste de erro).

import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// PNG 1x1 válido (mesmos bytes de tests/e2e/fixtures/avatar.png).
const PHOTO_FIXTURE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

export async function GET(): Promise<NextResponse> {
  if (process.env.E2E_FIXTURES !== '1') {
    return new NextResponse('Not found', { status: 404 });
  }
  return new NextResponse(PHOTO_FIXTURE_PNG, {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' },
  });
}
