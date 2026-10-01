import { NextResponse } from 'next/server';
import { prisma } from '@smartatende/database';
import { completeCardSetupSchema } from '@smartatende/validation';

import { billingErrorResponse, billingGuard } from '../guard';
import { finalizeCardSetup, listTenantCards } from '@/lib/billing/payment-methods';

export const dynamic = 'force-dynamic';

/**
 * Cartões salvos do tenant (Fase 11). GET lista da Stripe (marca + 4
 * dígitos + padrão); POST confirma no SERVIDOR o SetupIntent concluído
 * pelo PaymentElement no client — o client nunca decide o que foi salvo.
 */
export async function GET(): Promise<Response> {
  const guard = await billingGuard();
  if (guard.kind === 'response') return guard.response;

  try {
    const cards = await listTenantCards(guard.customerId);
    return NextResponse.json({ cards });
  } catch (error) {
    return billingErrorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  const guard = await billingGuard();
  if (guard.kind === 'response') return guard.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = completeCardSetupSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Cadastro de cartão inválido.' }, { status: 400 });
  }

  try {
    const result = await finalizeCardSetup(guard.customerId, parsed.data.setupIntentId);
    await prisma.auditLog.create({
      data: { action: 'billing.card_added', userId: guard.user.id, tenantId: guard.user.tenant.id },
    });
    return NextResponse.json({ card: result.card, becameDefault: result.becameDefault });
  } catch (error) {
    return billingErrorResponse(error);
  }
}
