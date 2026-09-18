import { NextResponse } from 'next/server';

import { requireAffiliateApi } from '@/lib/affiliate/api-guard';
import { getAffiliateDashboardData } from '@/lib/affiliate/affiliate-core';
import { getAffiliateBalance } from '@/lib/affiliate/payout-core';

export const dynamic = 'force-dynamic';

/** Visão geral do afiliado — todos os números escopados pela SESSÃO. */
export async function GET(): Promise<Response> {
  const auth = await requireAffiliateApi();
  if (auth instanceof NextResponse) return auth;

  const [data, balanceCents] = await Promise.all([
    getAffiliateDashboardData(auth.affiliate.id),
    getAffiliateBalance(auth.affiliate.id),
  ]);

  return NextResponse.json({ ...data, balanceCents });
}
