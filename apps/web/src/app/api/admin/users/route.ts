import { NextResponse } from 'next/server';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { listAdminUsers } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Lista de usuários (busca/filtro/paginação no backend — spec §6/§36). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const q = getQueryParam(request, 'q')?.slice(0, 200);
  const blockedRaw = getQueryParam(request, 'blocked');
  const blocked = blockedRaw === 'only' || blockedRaw === 'exclude' ? blockedRaw : undefined;

  const result = await listAdminUsers({ page, pageSize, q, blocked });
  return NextResponse.json(result);
}
