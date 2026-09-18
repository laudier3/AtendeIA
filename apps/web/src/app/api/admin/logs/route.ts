import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminAuditLogs } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Logs de auditoria com filtro por ação (nunca PII/secrets — spec §31). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const action = getQueryParam(request, 'action')?.slice(0, 100);
  const userId = getQueryParam(request, 'userId');

  const result = await listAdminAuditLogs({ page, pageSize, action, userId });
  return NextResponse.json(result);
}
