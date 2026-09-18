import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { requireAffiliateApi } from '@/lib/affiliate/api-guard';
import { listAffiliateCommissions } from '@/lib/affiliate/affiliate-core';
import { maskReferredName } from '@/lib/affiliate/mask';

export const dynamic = 'force-dynamic';

const STATUSES = ['PENDING', 'AVAILABLE', 'PAID', 'CANCELED', 'REVERSED'] as const;

/** Ganhos do afiliado (comissões próprias, escopadas pela sessão). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireAffiliateApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const rawStatus = getQueryParam(request, 'status');
  const status =
    rawStatus && (STATUSES as readonly string[]).includes(rawStatus) ? rawStatus : undefined;

  const data = await listAffiliateCommissions(auth.affiliate.id, { page, pageSize, status });

  return NextResponse.json({
    ...data,
    rows: data.rows.map((row) => ({
      ...row,
      referral: row.referral?.referredUser
        ? { referredUser: { name: maskReferredName(row.referral.referredUser.name) } }
        : row.referral,
    })),
  });
}
