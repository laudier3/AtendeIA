import { NextResponse } from 'next/server';
import { prisma } from '@smartatende/database';
import { payNowSchema } from '@smartatende/validation';

import { billingErrorResponse, billingGuard } from '../guard';
import { payNowWithCard } from '@/lib/billing/payment-methods';

export const dynamic = 'force-dynamic';

/**
 * Pagamento imediato com cartão salvo (Fase 11): encerra o trial ou quita
 * a fatura pendente com o cartão ESCOLHIDO. O estado real da assinatura
 * continua vindo do webhook (invoice.paid / subscription.updated) — esta
 * rota só dispara a cobrança e devolve o resultado da tentativa.
 */
export async function POST(request: Request): Promise<Response> {
  const guard = await billingGuard();
  if (guard.kind === 'response') return guard.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = payNowSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Cartão inválido.' }, { status: 400 });
  }

  try {
    const result = await payNowWithCard(guard.user.tenant.id, parsed.data.paymentMethodId);
    if (!result.ok) {
      // Cartão de outro customer é problema de autorização; cobrança em
      // andamento é conflito de concorrência; o resto é estado de
      // pagamento (nada a pagar, recusa) — erro honesto.
      if (result.code === 'FOREIGN_CARD') {
        return NextResponse.json({ error: result.message }, { status: 403 });
      }
      if (result.code === 'PAYMENT_IN_PROGRESS') {
        return NextResponse.json({ error: result.message, code: result.code }, { status: 409 });
      }
      return NextResponse.json({ error: result.message, code: result.code }, { status: 400 });
    }
    await prisma.auditLog.create({
      data: { action: 'billing.pay_now', userId: guard.user.id, tenantId: guard.user.tenant.id },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return billingErrorResponse(error);
  }
}
