/**
 * Integração do billing (Fase 3): Stripe mockada em nível de SDK (sem
 * rede), banco REAL. Cobre checkout → webhook → status real persistido,
 * idempotência de reenvio e falha-fechada do route handler (assinaturas
 * HMAC construídas localmente, como o Stripe faz).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * Mocks: `server-only` (não-React), o SDK `stripe` (vi.mock) e nada mais —
 * o handler é exercitado com Request reais e o banco é o de verdade.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const stripeMock = vi.hoisted(() => ({
  subscriptions: { retrieve: vi.fn() },
  products: { create: vi.fn() },
  prices: { create: vi.fn() },
  customers: { create: vi.fn() },
  checkout: { sessions: { create: vi.fn() } },
}));
vi.mock('stripe', () => ({
  default: class {
    subscriptions = stripeMock.subscriptions;
    products = stripeMock.products;
    prices = stripeMock.prices;
    customers = stripeMock.customers;
    checkout = stripeMock.checkout;
  },
}));

import { prisma } from '@atendeia/database';
import { POST } from '@/app/api/stripe/webhook/route';
import {
  BillingConfigError,
  createCheckoutSession,
  ensurePriceForPlan,
  syncSubscriptionFromStripeEvent,
} from '@/lib/billing/stripe';

const runId = randomUUID().slice(0, 8);
const WEBHOOK_SECRET = `whsec_teste_${runId}`;
const ORIGINAL_STRIPE_KEY = process.env.STRIPE_SECRET_KEY ?? null;
const ORIGINAL_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? null;

let tenantId = '';
let starterId = '';
let proId = '';
const eventIds: string[] = [];

const NOW_SECONDS = Math.floor(Date.now() / 1000);

function makeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub_teste_1',
    status: 'active',
    cancel_at_period_end: false,
    current_period_start: NOW_SECONDS - 86_400,
    current_period_end: NOW_SECONDS + 30 * 86_400,
    metadata: {},
    ...overrides,
  };
}

function makeEvent(type: string, object: unknown, id = `evt_${runId}_${eventIds.length + 1}`) {
  eventIds.push(id);
  return { id, type, data: { object } };
}

/** Header Stripe-Signature válido sobre o corpo exato (HMAC de t.body). */
function signHeader(body: string, timestamp = NOW_SECONDS) {
  const signature = createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestamp}.${body}`, 'utf8')
    .digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = `sk_test_${runId}`;
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

  const [starter, pro] = await Promise.all([
    prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } }),
    prisma.plan.findUniqueOrThrow({ where: { code: 'PRO' } }),
  ]);
  starterId = starter.id;
  proId = pro.id;

  const tenant = await prisma.tenant.create({
    data: { slug: `bill-${runId}`, name: 'Billing Tenant', planId: starterId },
  });
  tenantId = tenant.id;
});

beforeEach(() => {
  stripeMock.subscriptions.retrieve.mockReset();
  stripeMock.products.create.mockReset();
  stripeMock.prices.create.mockReset();
  stripeMock.customers.create.mockReset();
  stripeMock.checkout.sessions.create.mockReset();
});

afterAll(async () => {
  // Desfaz o que o teste criou: devolve o plano do tenant para STARTER,
  // limpa o stripePriceId de teste e remove tenant/assinatura/eventos.
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.webhookEvent.deleteMany({ where: { externalId: { in: eventIds } } });
  await prisma.subscription.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.plan.updateMany({ where: { id: starterId }, data: { stripePriceId: null } });

  if (ORIGINAL_STRIPE_KEY) process.env.STRIPE_SECRET_KEY = ORIGINAL_STRIPE_KEY;
  else delete process.env.STRIPE_SECRET_KEY;
  if (ORIGINAL_WEBHOOK_SECRET) process.env.STRIPE_WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
  else delete process.env.STRIPE_WEBHOOK_SECRET;

  await prisma.$disconnect();
});

describe('ensurePriceForPlan + createCheckoutSession (sem rede)', () => {
  it('sem STRIPE_SECRET_KEY → falha-fechada com erro honesto', async () => {
    const original = process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    try {
      await expect(ensurePriceForPlan(starterId)).rejects.toThrow(BillingConfigError);
    } finally {
      process.env.STRIPE_SECRET_KEY = original;
    }
  });

  it('cria Product+Price uma vez, persiste stripePriceId e reusa (idempotente)', async () => {
    stripeMock.products.create.mockResolvedValue({ id: 'prod_teste' });
    stripeMock.prices.create.mockResolvedValue({ id: 'price_teste_1' });

    const first = await ensurePriceForPlan(starterId);
    expect(first).toBe('price_teste_1');
    expect(stripeMock.products.create).toHaveBeenCalledTimes(1);
    expect(stripeMock.prices.create).toHaveBeenCalledWith(
      expect.objectContaining({
        unit_amount: 9900,
        currency: 'brl',
        recurring: { interval: 'month' },
      }),
    );

    const second = await ensurePriceForPlan(starterId);
    expect(second).toBe('price_teste_1');
    // Sem novas chamadas à Stripe: veio do banco.
    expect(stripeMock.products.create).toHaveBeenCalledTimes(1);
  });

  it('cria checkout com customer por tenant e Subscription nasce CANCELED (sem acesso)', async () => {
    stripeMock.customers.create.mockResolvedValue({ id: 'cus_teste_1' });
    stripeMock.checkout.sessions.create.mockResolvedValue({
      id: 'cs_teste_1',
      url: 'https://checkout.stripe.com/c/pay/cs_teste_1',
    });

    const url = await createCheckoutSession({
      tenantId,
      userEmail: 'billing@teste.local',
      planId: starterId,
      planCode: 'STARTER',
    });

    expect(url).toContain('cs_teste_1');
    const sessionArgs = stripeMock.checkout.sessions.create.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(sessionArgs.mode).toBe('subscription');
    expect(sessionArgs.client_reference_id).toBe(tenantId);
    expect(sessionArgs.subscription_data).toEqual({
      metadata: { tenantId, planCode: 'STARTER' },
    });

    // Linha criada com customer, mas SEM acesso (o gate é o status real).
    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.stripeCustomerId).toBe('cus_teste_1');
    expect(row.status).toBe('CANCELED');
  });
});

describe('syncSubscriptionFromStripeEvent (webhook real, SDK mockada)', () => {
  it('checkout.session.completed → ACTIVE + upgrade para PRO + idempotente', async () => {
    stripeMock.subscriptions.retrieve.mockResolvedValue(
      makeSubscription({ metadata: { tenantId, planCode: 'PRO' } }),
    );

    const event = makeEvent('checkout.session.completed', {
      mode: 'subscription',
      client_reference_id: tenantId,
      metadata: { planCode: 'PRO' },
      customer: 'cus_teste_1',
      subscription: 'sub_teste_1',
    });

    const first = await syncSubscriptionFromStripeEvent(event);
    expect(first).toEqual({ handled: true, replayed: false });

    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('ACTIVE');
    expect(subscription.stripeSubscriptionId).toBe('sub_teste_1');
    expect(subscription.planId).toBe(proId);
    expect(subscription.currentPeriodEnd).not.toBeNull();

    // Upgrade reflete no plano exibido do tenant.
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect(tenant.planId).toBe(proId);

    // Reenvio da Stripe → ack sem reprocessar (1 linha só).
    const replay = await syncSubscriptionFromStripeEvent(event);
    expect(replay).toEqual({ handled: true, replayed: true });
    expect(stripeMock.subscriptions.retrieve).toHaveBeenCalledTimes(1);
    const count = await prisma.webhookEvent.count({
      where: { source: 'STRIPE', externalId: event.id },
    });
    expect(count).toBe(1);
  });

  it('customer.subscription.deleted → CANCELED com canceledAt', async () => {
    const event = makeEvent(
      'customer.subscription.deleted',
      makeSubscription({
        id: 'sub_teste_1',
        status: 'canceled',
        metadata: { tenantId },
      }),
    );

    const result = await syncSubscriptionFromStripeEvent(event);
    expect(result.handled).toBe(true);

    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('CANCELED');
    expect(subscription.canceledAt).not.toBeNull();
  });

  it('invoice.payment_failed → PAST_DUE (dunning mantém acesso) e invoice.paid → ACTIVE', async () => {
    // Volta a ACTIVE antes de exercitar o fluxo de dunning.
    await prisma.subscription.update({ where: { tenantId }, data: { status: 'ACTIVE' } });

    const failed = makeEvent('invoice.payment_failed', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(failed);
    let subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('PAST_DUE');

    const paid = makeEvent('invoice.paid', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(paid);
    subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('ACTIVE');
  });

  it('evento desconhecido → ack (nunca derruba o webhook)', async () => {
    const result = await syncSubscriptionFromStripeEvent(
      makeEvent('charge.succeeded', { id: 'ch_1' }),
    );
    expect(result).toEqual({ handled: true, replayed: false });
  });
});

describe('POST /api/stripe/webhook (handler com Request real)', () => {
  const handlerEventId = `evt_handler_${runId}`;
  eventIds.push(handlerEventId);
  const validBody = JSON.stringify({
    id: handlerEventId,
    type: 'charge.succeeded', // desconhecido: processa como ack
    data: { object: { id: 'ch_1' } },
  });

  it('assinatura válida → 200; replay do mesmo evento → 200 replayed', async () => {
    const request = new Request('http://localhost/api/stripe/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': signHeader(validBody) },
      body: validBody,
    });
    const first = await POST(request);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true, replayed: false });

    const replay = await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': signHeader(validBody) },
        body: validBody,
      }),
    );
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, replayed: true });
  });

  it('corpo adulterado → 400', async () => {
    const tampered = validBody.replace('ch_1', 'ch_2');
    const request = new Request('http://localhost/api/stripe/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': signHeader(validBody) },
      body: tampered,
    });
    expect((await POST(request)).status).toBe(400);
  });

  it('sem header de assinatura → 400', async () => {
    const request = new Request('http://localhost/api/stripe/webhook', {
      method: 'POST',
      body: validBody,
    });
    expect((await POST(request)).status).toBe(400);
  });

  it('sem STRIPE_WEBHOOK_SECRET → 503 falha-fechada', async () => {
    const original = process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    try {
      const request = new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': signHeader(validBody) },
        body: validBody,
      });
      expect((await POST(request)).status).toBe(503);
    } finally {
      process.env.STRIPE_WEBHOOK_SECRET = original;
    }
  });

  it('corpo não-JSON → 400', async () => {
    const request = new Request('http://localhost/api/stripe/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': signHeader('não é json') },
      body: 'não é json',
    });
    expect((await POST(request)).status).toBe(400);
  });
});
