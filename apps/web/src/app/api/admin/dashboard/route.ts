import { NextResponse } from 'next/server';

import { getAdminDashboardStats } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Totais do dashboard administrativo (spec §5) — SUPER_ADMIN apenas. */
export async function GET(): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const stats = await getAdminDashboardStats();
  return NextResponse.json(stats);
}
