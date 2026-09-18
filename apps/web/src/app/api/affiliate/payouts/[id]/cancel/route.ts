import { NextResponse } from 'next/server';
import { uuidSchema } from '@smartatende/validation';

import { requireAffiliateApi } from '@/lib/affiliate/api-guard';
import { cancelPayout, PayoutError } from '@/lib/affiliate/payout-core';

export const dynamic = 'force-dynamic';

/**
 * Afiliado cancela o PRÓPRIO saque ainda em análise (REQUESTED). As
 * comissões reservadas voltam ao saldo disponível. Ownership por sessão.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireAffiliateApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Saque não encontrado.' }, { status: 404 });
  }

  try {
    await cancelPayout({ affiliateId: auth.affiliate.id, userId: auth.user.id, payoutId: id });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof PayoutError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 409;
      return NextResponse.json({ error: error.message }, { status });
    }
    throw error;
  }
}
