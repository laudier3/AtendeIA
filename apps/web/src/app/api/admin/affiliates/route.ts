import { NextResponse } from 'next/server';
import { adminAffiliateCreateSchema } from '@smartatende/validation';

import { getPagination, getQueryParam } from '@/lib/admin/api-helpers';
import { adminCreateAffiliate, listAdminAffiliates } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Lista de afiliados com máscara PIX e contagens (spec §29). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { page, pageSize } = getPagination(request);
  const q = getQueryParam(request, 'q')?.slice(0, 200);
  const statusRaw = getQueryParam(request, 'status');
  const status = statusRaw === 'ACTIVE' || statusRaw === 'DISABLED' ? statusRaw : undefined;

  const result = await listAdminAffiliates({ page, pageSize, q, status });
  return NextResponse.json(result);
}

/** Cria afiliado a partir de um usuário (ADMIN_CREATED_AFFILIATE). */
export async function POST(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = adminAffiliateCreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Usuário inválido.' }, { status: 400 });
  }

  const result = await adminCreateAffiliate({
    userId: parsed.data.userId,
    adminUserId: auth.id,
  });
  if (result === 'user_not_found') {
    return NextResponse.json({ error: 'Usuário não encontrado.' }, { status: 404 });
  }
  if (result === 'blocked') {
    return NextResponse.json(
      { error: 'Usuários bloqueados não podem virar afiliados.' },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true });
}
