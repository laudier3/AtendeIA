import { NextResponse } from 'next/server';

import { billingErrorResponse, billingGuard } from '../../guard';
import { createSetupIntent } from '@/lib/billing/payment-methods';

export const dynamic = 'force-dynamic';

/**
 * SetupIntent para o PaymentElement do dialog "Adicionar cartão" (Fase 11).
 * O client só busca o client_secret quando o usuário CLICA no botão —
 * nunca no carregamento da página (regra do E2E: nenhum objeto Stripe é
 * criado sem ação explícita do usuário).
 */
export async function POST(): Promise<Response> {
  const guard = await billingGuard();
  if (guard.kind === 'response') return guard.response;

  try {
    const { clientSecret } = await createSetupIntent(guard.customerId);
    return NextResponse.json({ clientSecret });
  } catch (error) {
    return billingErrorResponse(error);
  }
}
