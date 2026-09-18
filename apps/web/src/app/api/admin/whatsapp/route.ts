import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminWhatsAppConnections } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Conexões WhatsApp de todos os tenants — display apenas (nunca tokens). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const q = getQueryParam(request, 'q')?.slice(0, 200);

  const result = await listAdminWhatsAppConnections({ page, pageSize, q });
  return NextResponse.json(result);
}
