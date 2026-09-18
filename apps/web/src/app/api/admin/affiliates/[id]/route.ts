import { NextResponse } from 'next/server';
import { adminAffiliateStatusSchema, uuidSchema } from '@smartatende/validation';

import { adminSetAffiliateStatus, getAdminAffiliateDetail } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Perfil do afiliado: link, máscara PIX, histórico de chave (spec §29). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Afiliado não encontrado.' }, { status: 404 });
  }
  const affiliate = await getAdminAffiliateDetail(id);
  if (!affiliate) return NextResponse.json({ error: 'Afiliado não encontrado.' }, { status: 404 });
  return NextResponse.json(affiliate);
}

/** Ativa/desativa afiliado (auditado — spec §29). */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Afiliado não encontrado.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = adminAffiliateStatusSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Status inválido.' }, { status: 400 });
  }

  const result = await adminSetAffiliateStatus({
    affiliateId: id,
    status: parsed.data.status,
    adminUserId: auth.id,
  });
  if (result === 'not_found') {
    return NextResponse.json({ error: 'Afiliado não encontrado.' }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
