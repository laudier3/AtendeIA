import { NextResponse } from 'next/server';
import { prisma } from '@smartatende/database';
import { stripePaymentMethodIdSchema } from '@smartatende/validation';

import { billingErrorResponse, billingGuard } from '../../../guard';
import { setDefaultCard } from '@/lib/billing/payment-methods';

export const dynamic = 'force-dynamic';

/**
 * Define o cartão padrão do customer E da assinatura da Stripe (Fase 11)
 * — o padrão do checkout continua valendo nas renovações sem isso.
 */
export async function PUT(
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
    await setDefaultCard(guard.customerId, id);
    await prisma.auditLog.create({
      data: {
        action: 'billing.card_default',
        userId: guard.user.id,
        tenantId: guard.user.tenant.id,
      },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return billingErrorResponse(error);
  }
}
