import { NextResponse } from 'next/server';
import { prisma } from '@smartatende/database';
import { stripePaymentMethodIdSchema } from '@smartatende/validation';

import { billingErrorResponse, billingGuard } from '../../guard';
import { detachCard } from '@/lib/billing/payment-methods';

export const dynamic = 'force-dynamic';

/**
 * Remove um cartão salvo (Fase 11). A lib bloqueia a remoção do cartão
 * padrão de uma assinatura ativa (409) — nunca deixar a cobrança
 * automática sem cartão válido.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const guard = await billingGuard();
  if (guard.kind === 'response') return guard.response;

  const { id } = await params;
  if (!stripePaymentMethodIdSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Cartão inválido.' }, { status: 400 });
  }

  try {
    await detachCard(guard.customerId, id);
    await prisma.auditLog.create({
      data: {
        action: 'billing.card_removed',
        userId: guard.user.id,
        tenantId: guard.user.tenant.id,
      },
    });
    return NextResponse.json({ detached: true });
  } catch (error) {
    return billingErrorResponse(error);
  }
}
