import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { requireAffiliateApi } from '@/lib/affiliate/api-guard';
import { listAffiliateReferrals } from '@/lib/affiliate/affiliate-core';
import { maskReferredName } from '@/lib/affiliate/mask';

export const dynamic = 'force-dynamic';

const STATUSES = ['SIGNED_UP', 'CONVERTED', 'EXPIRED'] as const;

/**
 * Indicações do afiliado — nomes SEMPRE mascarados ("João ****", spec §23).
 * affiliateId vem da sessão; filtro de status por allowlist.
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireAffiliateApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const rawStatus = getQueryParam(request, 'status');
  const status =
    rawStatus && (STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as (typeof STATUSES)[number])
      : undefined;

  const data = await listAffiliateReferrals(auth.affiliate.id, { page, pageSize, status });

  return NextResponse.json({
    ...data,
    rows: data.rows.map((row) => ({
      ...row,
      referredUser: row.referredUser ? { name: maskReferredName(row.referredUser.name) } : null,
    })),
  });
}
