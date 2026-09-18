// ─── Proxy de consulta de CEP ─────────────────────────────────────
// O browser consulta AQUI (nunca a ViaCEP direto): validação no
// servidor, timeout e mapeamento de erros honestos (400 inválido, 404
// não encontrado, 503 indisponível). Dados públicos da ViaCEP podem ser
// cacheados entre usuários (s-maxage) — nada de dados do usuário aqui.

import { NextResponse } from 'next/server';

import { CepNotFoundError, CepUnavailableError, fetchCepData } from '@/lib/cep';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ cep: string }> },
): Promise<NextResponse> {
  const { cep } = await params;

  try {
    const data = await fetchCepData(cep);
    const response = NextResponse.json(data);
    response.headers.set('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=3600');
    return response;
  } catch (error) {
    if (error instanceof CepUnavailableError && error.status === 400) {
      return NextResponse.json({ message: 'CEP inválido — informe 8 dígitos.' }, { status: 400 });
    }
    if (error instanceof CepNotFoundError) {
      return NextResponse.json({ message: 'CEP não encontrado.' }, { status: 404 });
    }
    // Timeout/rede/HTTP: nunca detalhe interno para o client.
    console.error('[cep] falha na consulta:', error);
    return NextResponse.json(
      { message: 'Serviço de CEP indisponível no momento. Tente novamente.' },
      { status: 503 },
    );
  }
}
