import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import type { SessionUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import {
  CardSetupError,
  DefaultCardBlockedError,
  ForeignCardError,
  getTenantStripeCustomerId,
} from '@/lib/billing/payment-methods';
import { BillingConfigError } from '@/lib/billing/stripe';

/**
 * Guarda comum das rotas de cartões (Fase 11): sessão → permissão →
 * customer Stripe do tenant vindo do banco. Sem linha de assinatura com
 * customer a rota responde 409 — quem nunca assinou não tem cartão, e o
 * E2E do demo (customer NULL no seed) nunca chega a chamar a Stripe.
 */

export type BillingGuard =
  { kind: 'ok'; user: SessionUser; customerId: string } | { kind: 'response'; response: Response };

export async function billingGuard(): Promise<BillingGuard> {
  const user = await getCurrentUser();
  if (!user) {
    return {
      kind: 'response',
      response: NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 }),
    };
  }
  if (!canManageTenant(user.tenant.role)) {
    return {
      kind: 'response',
      response: NextResponse.json(
        { error: 'Seu perfil não tem permissão para gerenciar pagamentos.' },
        { status: 403 },
      ),
    };
  }
  const customerId = await getTenantStripeCustomerId(user.tenant.id);
  if (!customerId) {
    return {
      kind: 'response',
      response: NextResponse.json(
        { error: 'Nenhum cadastro de pagamento para esta conta. Assine um plano primeiro.' },
        { status: 409 },
      ),
    };
  }
  return { kind: 'ok', user, customerId };
}

/** Mapeia os erros tipados do billing para respostas honestas em pt-BR. */
export function billingErrorResponse(error: unknown): Response {
  if (error instanceof BillingConfigError) {
    console.error('[billing] Stripe não configurada no servidor.');
    return NextResponse.json({ error: error.message }, { status: 503 });
  }
  if (error instanceof CardSetupError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof ForeignCardError) {
    return NextResponse.json({ error: error.message }, { status: 403 });
  }
  if (error instanceof DefaultCardBlockedError) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }
  console.error('[billing] erro inesperado:', error);
  return NextResponse.json(
    { error: 'Não foi possível concluir a operação. Tente novamente em instantes.' },
    { status: 502 },
  );
}
