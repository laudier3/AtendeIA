import { NextResponse } from 'next/server';
import { uuidSchema } from '@smartatende/validation';

import { getAdminTenantDetail } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Detalhe do tenant: usuários, plano, assinatura, conexões WhatsApp
 * (display apenas — nunca tokens, spec §7/§31). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Tenant não encontrado.' }, { status: 404 });
  }
  const tenant = await getAdminTenantDetail(id);
  if (!tenant) return NextResponse.json({ error: 'Tenant não encontrado.' }, { status: 404 });
  return NextResponse.json(tenant);
}
