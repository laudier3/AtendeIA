import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminReferrals } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

const STATUSES = ['ATTRIBUTED', 'SIGNED_UP', 'CONVERTED', 'EXPIRED'] as const;
const PERIODS = ['7d', '30d', '90d'] as const;

/** Indicações com filtros (afiliado, período, status) — spec §29. */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const q = getQueryParam(request, 'q')?.slice(0, 200);
  const affiliateId = getQueryParam(request, 'affiliateId');
  const statusRaw = getQueryParam(request, 'status');
  const status = (STATUSES as readonly string[]).includes(statusRaw ?? '')
    ? (statusRaw as (typeof STATUSES)[number])
    : undefined;
  const periodRaw = getQueryParam(request, 'period');
  const period = (PERIODS as readonly string[]).includes(periodRaw ?? '')
    ? (periodRaw as (typeof PERIODS)[number])
    : undefined;

  const result = await listAdminReferrals({ page, pageSize, q, affiliateId, status, period });
  return NextResponse.json(result);
}
