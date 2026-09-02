import { NextResponse } from 'next/server';

import {
  BillingConfigError,
  getStripe,
  syncSubscriptionFromStripeEvent,
} from '@/lib/billing/stripe';
import { verifyStripeWebhookSignature } from '@/lib/billing/stripe-signature';

export const dynamic = 'force-dynamic';

/**
 * Webhook da Stripe (spec §13: status REAL da assinatura vem daqui, nunca
 * do client). O corpo é lido como texto BRUTO antes de qualquer parse —
 * a assinatura é HMAC sobre os bytes exatos. Falha-fechada:
 * - sem STRIPE_WEBHOOK_SECRET → 503 (não processa nada);
 * - assinatura inválida/ausente → 400;
 * - erro real de processamento → 500 (a Stripe reenvia; a idempotência
 *   em WebhookEvent garante que reenvio não duplique nada).
 * Eventos desconhecidos recebem 200 (ack) e são apenas registrados.
 */
export async function POST(request: Request): Promise<Response> {
  const rawBody = await request.text();

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return NextResponse.json(
      { error: 'STRIPE_WEBHOOK_SECRET não configurada no servidor.' },
      { status: 503 },
    );
  }

  const signature = request.headers.get('stripe-signature');
  if (!signature || !verifyStripeWebhookSignature(rawBody, signature, webhookSecret)) {
    return NextResponse.json({ error: 'Assinatura do webhook inválida.' }, { status: 400 });
  }

  let event: unknown;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Corpo do webhook não é JSON válido.' }, { status: 400 });
  }
  const typed = event as { id?: unknown; type?: unknown };
  if (typeof typed.id !== 'string' || typeof typed.type !== 'string') {
    return NextResponse.json({ error: 'Evento sem id/type.' }, { status: 400 });
  }

  if (!getStripe()) {
    return NextResponse.json(
      { error: 'STRIPE_SECRET_KEY não configurada no servidor.' },
      { status: 503 },
    );
  }

  try {
    const data = ((event as { data?: unknown }).data ?? { object: null }) as { object: unknown };
    const result = await syncSubscriptionFromStripeEvent({ id: typed.id, type: typed.type, data });
    return NextResponse.json({ received: true, replayed: result.replayed });
  } catch (error) {
    if (error instanceof BillingConfigError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    // Erro real: 500 para a Stripe reenviar. Nunca logar payload/secrets.
    console.error('[stripe-webhook] falha ao processar evento:', error);
    return NextResponse.json({ error: 'Falha ao processar o webhook.' }, { status: 500 });
  }
}
