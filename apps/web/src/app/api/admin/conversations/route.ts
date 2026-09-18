import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminConversations } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Conversas de todos os tenants (busca + filtro por tenant — spec §5). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const q = getQueryParam(request, 'q')?.slice(0, 200);
  const tenantId = getQueryParam(request, 'tenantId');

  const result = await listAdminConversations({ page, pageSize, q, tenantId });
  return NextResponse.json(result);
}
