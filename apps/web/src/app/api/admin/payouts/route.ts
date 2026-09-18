import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminPayouts } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Saques com filtro de status (spec §28/§29). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const statusRaw = getQueryParam(request, 'status');
  const status =
    statusRaw === 'REQUESTED' || statusRaw === 'PAID' || statusRaw === 'CANCELED'
      ? statusRaw
      : undefined;

  const result = await listAdminPayouts({ page, pageSize, status });
  return NextResponse.json(result);
}
