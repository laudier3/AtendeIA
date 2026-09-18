import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminCommissions } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

const STATUSES = ['PENDING', 'AVAILABLE', 'PAID', 'CANCELED', 'REVERSED'] as const;

/** Comissões com filtros de status/afiliado (spec §29). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const affiliateId = getQueryParam(request, 'affiliateId');
  const statusRaw = getQueryParam(request, 'status');
  const status = (STATUSES as readonly string[]).includes(statusRaw ?? '') ? statusRaw : undefined;

  const result = await listAdminCommissions({ page, pageSize, status, affiliateId });
  return NextResponse.json(result);
}
