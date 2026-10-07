import { NextResponse } from 'next/server';
import { uuidSchema } from '@smartatende/validation';

import { adminCancelSubscription } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/**
 * Cancelamento IMEDIATO de uma assinatura pelo admin (spec §13): corta na
 * Stripe (best-effort), marca CANCELED no banco e pausa a integração
 * WhatsApp do tenant na hora.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Assinatura não encontrada.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  if ((body as { cancel?: unknown } | null)?.cancel !== true) {
    return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 });
  }

  const result = await adminCancelSubscription({ subscriptionId: id, adminUserId: auth.id });
  if (result.status === 'not_found') {
    return NextResponse.json({ error: 'Assinatura não encontrada.' }, { status: 404 });
  }
  if (result.status === 'not_cancellable') {
    return NextResponse.json({ error: 'Assinatura já cancelada.' }, { status: 409 });
  }
  return NextResponse.json({
    ok: true,
    message:
      result.pausedConnections > 0
        ? `Assinatura cancelada — ${result.pausedConnections} integração(ões) WhatsApp pausada(s).`
        : 'Assinatura cancelada.',
  });
}
