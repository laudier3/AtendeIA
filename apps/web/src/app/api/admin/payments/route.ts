import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminPayments } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Pagamentos/vendas de todos os tenants (spec §5). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const q = getQueryParam(request, 'q')?.slice(0, 200);
  const statusRaw = getQueryParam(request, 'status');
  const status = statusRaw === 'PAID' || statusRaw === 'REFUNDED' ? statusRaw : undefined;

  const result = await listAdminPayments({ page, pageSize, q, status });
  return NextResponse.json(result);
}
