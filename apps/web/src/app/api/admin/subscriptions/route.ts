import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminSubscriptions } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Lista de assinaturas com filtro de status (spec §7/§8). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const q = getQueryParam(request, 'q')?.slice(0, 200);
  const statusRaw = getQueryParam(request, 'status');
  const status =
    statusRaw === 'ACTIVE' || statusRaw === 'PAST_DUE' || statusRaw === 'CANCELED'
      ? statusRaw
      : undefined;

  const result = await listAdminSubscriptions({ page, pageSize, q, status });
  return NextResponse.json(result);
}
