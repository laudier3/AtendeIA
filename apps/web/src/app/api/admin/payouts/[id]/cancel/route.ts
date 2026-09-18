import { NextResponse } from 'next/server';
import { adminPayoutProcessSchema, uuidSchema } from '@smartatende/validation';

import { adminCancelPayout } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Admin cancela saque REQUESTED — comissões voltam ao saldo (spec §28). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Saque não encontrado.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const parsed = adminPayoutProcessSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  const result = await adminCancelPayout({
    payoutId: id,
    adminUserId: auth.id,
    notes: parsed.data.notes,
  });
  if (result === 'not_found') {
    return NextResponse.json({ error: 'Saque não encontrado.' }, { status: 404 });
  }
  if (result === 'invalid_state') {
    return NextResponse.json(
      { error: 'Somente saques em análise podem ser cancelados.' },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true });
}
