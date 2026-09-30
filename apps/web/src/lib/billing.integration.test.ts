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

import { prisma } from '@smartatende/database';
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
const ORIGINAL_RESEND_KEY = process.env.RESEND_API_KEY ?? null;
const ORIGINAL_RESEND_FROM = process.env.RESEND_FROM ?? null;

let tenantId = '';
let starterId = '';
let proId = '';
let ownerUserId = '';
const OWNER_EMAIL = `owner-${runId}@teste.local`;
const eventIds: string[] = [];

const NOW_SECONDS = Math.floor(Date.now() / 1000);

function makeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub_teste_1',
    status: 'active',
    cancel_at_period_end: false,
    current_period_start: NOW_SECONDS - 86_400,
    current_period_end: NOW_SECONDS + 30 * 86_400,
    trial_end: null,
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

  // Mailer AUSENTE de propósito (determinístico): sendEmail grava EmailLog
  // NOT_CONFIGURED sem enfileirar — nenhum job vai para a fila real
  // `emails`, que pertence ao teste do email-flow (obliteração cruzada
  // apagaria os jobs do worker de teste dele — ver email-flow.test).
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;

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

  // Owner do tenant — destinatário dos e-mails de pagamento (Fase 8).
  const owner = await prisma.user.create({
    data: { email: OWNER_EMAIL, name: 'Owner Billing' },
  });
  ownerUserId = owner.id;
  await prisma.userTenant.create({
    data: { userId: owner.id, tenantId: tenant.id, role: 'OWNER' },
  });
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
  await prisma.emailLog.deleteMany({ where: { tenantId } });
  await prisma.userTenant.deleteMany({ where: { userId: ownerUserId } });
  await prisma.user.deleteMany({ where: { id: ownerUserId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.plan.updateMany({ where: { id: starterId }, data: { stripePriceId: null } });

  if (ORIGINAL_STRIPE_KEY) process.env.STRIPE_SECRET_KEY = ORIGINAL_STRIPE_KEY;
  else delete process.env.STRIPE_SECRET_KEY;
  if (ORIGINAL_WEBHOOK_SECRET) process.env.STRIPE_WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
  else delete process.env.STRIPE_WEBHOOK_SECRET;
  if (ORIGINAL_RESEND_KEY) process.env.RESEND_API_KEY = ORIGINAL_RESEND_KEY;
  else delete process.env.RESEND_API_KEY;
  if (ORIGINAL_RESEND_FROM) process.env.RESEND_FROM = ORIGINAL_RESEND_FROM;
  else delete process.env.RESEND_FROM;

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
        unit_amount: 4900,
        currency: 'brl',
        recurring: { interval: 'month' },
      }),
    );

    const second = await ensurePriceForPlan(starterId);
    expect(second).toBe('price_teste_1');
    // Sem novas chamadas à Stripe: veio do banco.
    expect(stripeMock.products.create).toHaveBeenCalledTimes(1);
  });

  it('cria checkout EMBUTIDO com trial de 15 dias, customer por tenant e Subscription nasce CANCELED', async () => {
    stripeMock.customers.create.mockResolvedValue({ id: 'cus_teste_1' });
    stripeMock.checkout.sessions.create.mockResolvedValue({
      id: 'cs_teste_1',
      client_secret: 'cs_secret_teste_1',
    });

    const result = await createCheckoutSession({
      tenantId,
      userEmail: 'billing@teste.local',
      planId: starterId,
      planCode: 'STARTER',
    });

    expect(result).toEqual({ clientSecret: 'cs_secret_teste_1' });
    const sessionArgs = stripeMock.checkout.sessions.create.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(sessionArgs.mode).toBe('subscription');
    expect(sessionArgs.ui_mode).toBe('embedded_page');
    expect(sessionArgs.payment_method_types).toEqual(['card']);
    expect(sessionArgs.client_reference_id).toBe(tenantId);
    expect(sessionArgs.subscription_data).toEqual({
      metadata: { tenantId, planCode: 'STARTER' },
      trial_period_days: 15,
    });

    // Linha criada com customer, mas SEM acesso (o gate é o status real).
    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.stripeCustomerId).toBe('cus_teste_1');
    expect(row.status).toBe('CANCELED');
    expect(row.trialEndsAt).toBeNull();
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

  it('trialing → TRIALING com trialEndsAt; invoice.paid do trial NÃO vira ACTIVE; update active encerra o trial', async () => {
    // subscription criada em trialing (checkout com trial de 15 dias).
    const trialingEvent = makeEvent(
      'customer.subscription.updated',
      makeSubscription({
        id: 'sub_teste_trial',
        status: 'trialing',
        metadata: { tenantId, planCode: 'STARTER' },
        trial_end: NOW_SECONDS + 15 * 86_400,
      }),
    );
    await syncSubscriptionFromStripeEvent(trialingEvent);
    let subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('TRIALING');
    expect(subscription.trialEndsAt).toEqual(new Date((NOW_SECONDS + 15 * 86_400) * 1000));

    // A fatura de US$0 do dia 0 dispara invoice.paid — sem o guard viraria
    // ACTIVE e confirmaria comissão indevidamente. Fica TRIALING.
    const trialInvoice = makeEvent('invoice.paid', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(trialInvoice);
    subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('TRIALING');

    // Fim do trial: o update real da Stripe transiciona para active e
    // limpa o trialEndsAt (confiar no status, nunca no campo trial_end).
    const activeEvent = makeEvent(
      'customer.subscription.updated',
      makeSubscription({
        id: 'sub_teste_trial',
        status: 'active',
        metadata: { tenantId, planCode: 'STARTER' },
        trial_end: NOW_SECONDS + 15 * 86_400, // o objeto mantém o valor antigo
      }),
    );
    await syncSubscriptionFromStripeEvent(activeEvent);
    subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('ACTIVE');
    expect(subscription.trialEndsAt).toBeNull();
  });

  it('falha no meio NÃO registra o evento — o reenvio da Stripe reprocessa (idempotência real)', async () => {
    stripeMock.subscriptions.retrieve
      .mockRejectedValueOnce(new Error('Stripe API fora do ar'))
      .mockResolvedValue(makeSubscription({ metadata: { tenantId, planCode: 'STARTER' } }));

    const event = makeEvent('checkout.session.completed', {
      mode: 'subscription',
      client_reference_id: tenantId,
      metadata: { planCode: 'STARTER' },
      customer: 'cus_teste_1',
      subscription: 'sub_teste_1',
    });

    await expect(syncSubscriptionFromStripeEvent(event)).rejects.toThrow('Stripe API fora do ar');
    // Nada registrado: o reenvio NÃO é engolido como replay.
    expect(
      await prisma.webhookEvent.count({ where: { source: 'STRIPE', externalId: event.id } }),
    ).toBe(0);

    // Reenvio da Stripe com a API de volta → processa e registra.
    const retry = await syncSubscriptionFromStripeEvent(event);
    expect(retry).toEqual({ handled: true, replayed: false });
    expect(
      await prisma.webhookEvent.count({ where: { source: 'STRIPE', externalId: event.id } }),
    ).toBe(1);
  });

  it('evento desconhecido → ack (nunca derruba o webhook)', async () => {
    const result = await syncSubscriptionFromStripeEvent(
      makeEvent('charge.succeeded', { id: 'ch_1' }),
    );
    expect(result).toEqual({ handled: true, replayed: false });
  });
});

describe('e-mails de pagamento (Fase 8)', () => {
  type PaymentEmailTemplate =
    'SUBSCRIPTION_CREATED' | 'SUBSCRIPTION_CANCELED' | 'PAYMENT_FAILED' | 'SUBSCRIPTION_RENEWED';

  async function emailLogCount(template: PaymentEmailTemplate): Promise<number> {
    return prisma.emailLog.count({ where: { template, tenantId } });
  }

  async function lastEmailLog(template: PaymentEmailTemplate) {
    return prisma.emailLog.findFirstOrThrow({
      where: { template, tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Os envios são fire-and-forget por contrato (o webhook nunca espera o
   * e-mail) — o teste espera o EmailLog ALCANÇAR a contagem esperada.
   * Isso também drena os envios assíncronos dos testes anteriores do
   * arquivo (mesmo tenant): cada baseline abaixo inclui os deles.
   */
  async function waitForEmailLogCount(
    template: PaymentEmailTemplate,
    count: number,
  ): Promise<void> {
    await vi.waitFor(
      async () => {
        expect(await emailLogCount(template)).toBe(count);
      },
      { timeout: 5_000, interval: 50 },
    );
  }

  it('checkout.session.completed → SUBSCRIPTION_CREATED para o owner (replay não reenvia)', async () => {
    // Baseline: os checkouts dos describes anteriores (mesmo tenant) já
    // enviaram 2 (o 1º checkout + o replay real do teste de idempotência).
    await waitForEmailLogCount('SUBSCRIPTION_CREATED', 2);

    stripeMock.subscriptions.retrieve.mockResolvedValue(
      makeSubscription({ metadata: { tenantId, planCode: 'STARTER' } }),
    );

    const event = makeEvent('checkout.session.completed', {
      mode: 'subscription',
      client_reference_id: tenantId,
      metadata: { planCode: 'STARTER' },
      customer: 'cus_teste_1',
      subscription: 'sub_teste_1',
    });

    await syncSubscriptionFromStripeEvent(event);
    await waitForEmailLogCount('SUBSCRIPTION_CREATED', 3);

    const log = await lastEmailLog('SUBSCRIPTION_CREATED');
    expect(log.to).toBe(OWNER_EMAIL);
    expect(log.userId).toBe(ownerUserId);
    expect(log.subject).toBe('Assinatura confirmada — smartatende');
    // Mailer ausente no teste: degradação honesta gravada (sem fila/rede).
    expect(log.status).toBe('NOT_CONFIGURED');

    // Replay do MESMO evento → ack sem novo e-mail (nada a esperar: o
    // replay não dispara helper algum, então a contagem fica estável).
    await syncSubscriptionFromStripeEvent(event);
    expect(await emailLogCount('SUBSCRIPTION_CREATED')).toBe(3);
  });

  it('customer.subscription.deleted → SUBSCRIPTION_CANCELED para o owner', async () => {
    // Baseline: o deleted do describe anterior já enviou 1.
    await waitForEmailLogCount('SUBSCRIPTION_CANCELED', 1);

    const event = makeEvent(
      'customer.subscription.deleted',
      makeSubscription({ id: 'sub_teste_1', status: 'canceled', metadata: { tenantId } }),
    );

    await syncSubscriptionFromStripeEvent(event);
    await waitForEmailLogCount('SUBSCRIPTION_CANCELED', 2);

    const log = await lastEmailLog('SUBSCRIPTION_CANCELED');
    expect(log.to).toBe(OWNER_EMAIL);
    expect(log.subject).toBe('Assinatura cancelada — smartatende');
  });

  it('invoice.payment_failed → PAYMENT_FAILED só na transição real (replay/invoice repetida não reenviam)', async () => {
    // Baseline: o payment_failed do describe anterior já enviou 1.
    await waitForEmailLogCount('PAYMENT_FAILED', 1);

    // Volta a ACTIVE para a transição existir.
    await prisma.subscription.update({ where: { tenantId }, data: { status: 'ACTIVE' } });

    const failed = makeEvent('invoice.payment_failed', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(failed);
    await waitForEmailLogCount('PAYMENT_FAILED', 2);

    const log = await lastEmailLog('PAYMENT_FAILED');
    expect(log.to).toBe(OWNER_EMAIL);
    expect(log.subject).toBe('Problema no pagamento — smartatende');

    // Replay do mesmo evento → sem novo e-mail.
    await syncSubscriptionFromStripeEvent(failed);
    expect(await emailLogCount('PAYMENT_FAILED')).toBe(2);

    // Nova invoice, mas status já é PAST_DUE → sem transição, sem e-mail.
    const another = makeEvent('invoice.payment_failed', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(another);
    expect(await emailLogCount('PAYMENT_FAILED')).toBe(2);
  });

  it('invoice.paid: PAST_DUE → RENEWED, CANCELED → CREATED, ACTIVE → nada', async () => {
    // Baselines: 1 RENEWED (describe anterior) e 3 CREATED (os três
    // checkouts do arquivo). Estado atual: PAST_DUE (teste anterior).
    await waitForEmailLogCount('SUBSCRIPTION_RENEWED', 1);
    await waitForEmailLogCount('SUBSCRIPTION_CREATED', 3);

    // PAST_DUE → renovação paga.
    const paidAfterDunning = makeEvent('invoice.paid', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(paidAfterDunning);
    await waitForEmailLogCount('SUBSCRIPTION_RENEWED', 2);

    const renewed = await lastEmailLog('SUBSCRIPTION_RENEWED');
    expect(renewed.to).toBe(OWNER_EMAIL);
    expect(renewed.subject).toBe('Pagamento confirmado — smartatende');
    expect((await prisma.subscription.findUniqueOrThrow({ where: { tenantId } })).status).toBe(
      'ACTIVE',
    );

    // CANCELED → pago sem checkout: mensagem de assinatura nova.
    await prisma.subscription.update({ where: { tenantId }, data: { status: 'CANCELED' } });
    const paidAfterCancel = makeEvent('invoice.paid', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(paidAfterCancel);
    await waitForEmailLogCount('SUBSCRIPTION_CREATED', 4);

    // ACTIVE → pago repetido: NENHUM e-mail novo (o checkout já avisou).
    const paidAgain = makeEvent('invoice.paid', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(paidAgain);
    expect(await emailLogCount('SUBSCRIPTION_RENEWED')).toBe(2);
    expect(await emailLogCount('SUBSCRIPTION_CREATED')).toBe(4);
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
