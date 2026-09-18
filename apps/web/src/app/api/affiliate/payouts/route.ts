import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { requireAffiliateApi } from '@/lib/affiliate/api-guard';
import { listAffiliatePayouts } from '@/lib/affiliate/affiliate-core';
import { PayoutError, requestPayout } from '@/lib/affiliate/payout-core';

export const dynamic = 'force-dynamic';

const STATUSES = ['REQUESTED', 'PAID', 'CANCELED'] as const;

function payoutErrorResponse(error: PayoutError): NextResponse {
  if (error.code === 'NOT_FOUND') {
    return NextResponse.json({ error: error.message }, { status: 404 });
  }
  return NextResponse.json(
    {
      error: error.message,
      code: error.code,
      balanceCents: error.balanceCents,
      minimumPayoutCents: error.minimumPayoutCents,
    },
    { status: 409 },
  );
}

/** Histórico de saques do afiliado (escopo: sessão). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireAffiliateApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const rawStatus = getQueryParam(request, 'status');
  const status =
    rawStatus && (STATUSES as readonly string[]).includes(rawStatus) ? rawStatus : undefined;

  const data = await listAffiliatePayouts(auth.affiliate.id, { page, pageSize, status });
  return NextResponse.json(data);
}

/**
 * Solicita saque do saldo TOTAL disponível (spec §27/§30): valor calculado
 * no backend dentro de transação com lock — nunca recebido do cliente.
 * Concorrência: dois requests simultâneos → apenas um aprovado.
 */
export async function POST(): Promise<Response> {
  const auth = await requireAffiliateApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const result = await requestPayout({ affiliateId: auth.affiliate.id, userId: auth.user.id });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof PayoutError) return payoutErrorResponse(error);
    throw error;
  }
}
