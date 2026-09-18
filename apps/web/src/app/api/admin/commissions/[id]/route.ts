import { NextResponse } from 'next/server';
import { adminCommissionTransitionSchema, uuidSchema } from '@smartatende/validation';

import { adminTransitionCommission } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Aprovar/cancelar/reverter comissão — SEMPRE auditado (spec §27/§29). */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Comissão não encontrada.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = adminCommissionTransitionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Transição inválida.' }, { status: 400 });
  }

  const result = await adminTransitionCommission({
    commissionId: id,
    transition: parsed.data.transition,
    adminUserId: auth.id,
  });
  if (result === 'not_found') {
    return NextResponse.json({ error: 'Comissão não encontrada.' }, { status: 404 });
  }
  if (result === 'invalid_state') {
    return NextResponse.json(
      { error: 'Esta comissão não aceita esta transição no status atual.' },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true });
}
