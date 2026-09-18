import { NextResponse } from 'next/server';
import { adminPayoutProcessSchema, uuidSchema } from '@smartatende/validation';

import { requireSuperAdminApi } from '@/lib/admin/authz';
import { payPayout, PayoutError } from '@/lib/affiliate/payout-core';

export const dynamic = 'force-dynamic';

/**
 * Admin marca o saque como PAGO — o pagamento aconteceu FORA do sistema
 * (PIX manual, spec §28). Registra comprovante/referência, admin, data e
 * notas; comissões vinculadas viram PAID. Auditado.
 */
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

  try {
    const result = await payPayout({
      payoutId: id,
      adminUserId: auth.id,
      externalReference: parsed.data.externalReference ?? null,
      notes: parsed.data.notes ?? null,
    });
    return NextResponse.json({ ok: true, amountCents: result.amountCents });
  } catch (error) {
    if (error instanceof PayoutError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 409;
      return NextResponse.json({ error: error.message }, { status });
    }
    throw error;
  }
}
