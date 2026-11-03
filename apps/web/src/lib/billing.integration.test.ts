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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const stripeMock = vi.hoisted(() => ({
  subscriptions: { retrieve: vi.fn(), update: vi.fn(), cancel: vi.fn() },
  products: { create: vi.fn() },
  prices: { create: vi.fn() },
  customers: { create: vi.fn(), retrieve: vi.fn(), update: vi.fn() },
  checkout: { sessions: { create: vi.fn() } },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
  paymentMethods: { list: vi.fn(), retrieve: vi.fn(), detach: vi.fn() },
  invoices: { list: vi.fn(), retrieve: vi.fn(), pay: vi.fn() },
  // Classes de erro reais da Stripe (a lib checa instanceof no catch).
  StripeCardError: class extends Error {
    code?: string;
    decline_code?: string;
  },
  StripeInvalidRequestError: class extends Error {},
}));
vi.mock('stripe', () => ({
  default: class {
    static errors = {
      StripeCardError: stripeMock.StripeCardError,
      StripeInvalidRequestError: stripeMock.StripeInvalidRequestError,
    };
    subscriptions = stripeMock.subscriptions;
    products = stripeMock.products;
    prices = stripeMock.prices;
    customers = stripeMock.customers;
    checkout = stripeMock.checkout;
    setupIntents = stripeMock.setupIntents;
    paymentMethods = stripeMock.paymentMethods;
    invoices = stripeMock.invoices;
  },
}));

import { prisma } from '@smartatende/database';
import { POST } from '@/app/api/stripe/webhook/route';
import { adminCancelSubscription, adminUpdatePlan, listAdminPlans } from '@/lib/admin/admin-core';
import {
  BillingConfigError,
  applyCheckoutSessionState,
  createCheckoutSession,
  ensurePriceForPlan,
  refreshSubscriptionFromStripe,
  syncSubscriptionFromStripeEvent,
} from '@/lib/billing/stripe';
import {
  CardSetupError,
  createSetupIntent,
  DefaultCardBlockedError,
  detachCard,
  finalizeCardSetup,
  listTenantCards,
  payNowWithCard,
  setDefaultCard,
  setSubscriptionCancellationAtPeriodEnd,
} from '@/lib/billing/payment-methods';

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
  stripeMock.subscriptions.update.mockReset();
  stripeMock.subscriptions.cancel.mockReset();
  stripeMock.products.create.mockReset();
  stripeMock.prices.create.mockReset();
  stripeMock.customers.create.mockReset();
  stripeMock.customers.retrieve.mockReset();
  stripeMock.customers.update.mockReset();
  stripeMock.checkout.sessions.create.mockReset();
  stripeMock.setupIntents.create.mockReset();
  stripeMock.setupIntents.retrieve.mockReset();
  stripeMock.paymentMethods.list.mockReset();
  stripeMock.paymentMethods.retrieve.mockReset();
  stripeMock.paymentMethods.detach.mockReset();
  stripeMock.invoices.list.mockReset();
  stripeMock.invoices.retrieve.mockReset();
  stripeMock.invoices.pay.mockReset();
});

afterAll(async () => {
  // Desfaz o que o teste criou: devolve o plano do tenant para STARTER,
  // limpa o stripePriceId de teste e remove tenant/assinatura/eventos.
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.webhookEvent.deleteMany({ where: { externalId: { in: eventIds } } });
  await prisma.whatsAppConnection.deleteMany({ where: { tenantId } });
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

  it('cria checkout EMBUTIDO com trial de 7 dias, customer por tenant e Subscription nasce CANCELED', async () => {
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
    // Fase 11: o return_url carrega {CHECKOUT_SESSION_ID} — a tela de
    // sucesso PROVA a sessão no servidor (nunca confia só no client).
    expect(sessionArgs.return_url).toContain(
      '/painel/planos/checkout/sucesso?plano=STARTER&session_id={CHECKOUT_SESSION_ID}',
    );
    // Cartão digitado no checkout nasce salvo com allow_redisplay 'always'
    // (aparece na página Cartões e em checkouts futuros).
    expect(sessionArgs.payment_method_data).toEqual({ allow_redisplay: 'always' });
    // Trial de 7 dias: nada é cobrado no checkout — a 1ª fatura real
    // nasce automaticamente no fim do teste, cobrando o cartão cadastrado.
    expect(sessionArgs.subscription_data).toEqual({
      metadata: { tenantId, planCode: 'STARTER' },
      trial_period_days: 7,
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
      payment_status: 'paid',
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

  it('checkout.session.completed: unpaid NÃO ativa; no_payment_required ativa TRIALING (trial de 7 dias)', async () => {
    // Estado de partida sem acesso: o gate precisa provar que não muda.
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'CANCELED', stripeSubscriptionId: null },
    });

    // unpaid: não há pagamento nem trial — nunca fingir sucesso (spec §40).
    const unpaidEvent = makeEvent('checkout.session.completed', {
      mode: 'subscription',
      client_reference_id: tenantId,
      metadata: { planCode: 'STARTER' },
      customer: 'cus_teste_1',
      subscription: 'sub_teste_1',
      payment_status: 'unpaid',
    });
    await syncSubscriptionFromStripeEvent(unpaidEvent);
    expect(stripeMock.subscriptions.retrieve).not.toHaveBeenCalled();
    let subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('CANCELED');
    expect(subscription.stripeSubscriptionId).toBeNull();

    // no_payment_required: sessão de trial concluída sem cobrança — a
    // subscription nasce trialing na Stripe e o acesso libera AGORA (a 1ª
    // cobrança vem no fim dos 7 dias).
    stripeMock.subscriptions.retrieve.mockResolvedValue(
      makeSubscription({
        status: 'trialing',
        trial_end: NOW_SECONDS + 7 * 86_400,
        metadata: { tenantId, planCode: 'STARTER' },
      }),
    );
    const trialEvent = makeEvent('checkout.session.completed', {
      mode: 'subscription',
      client_reference_id: tenantId,
      metadata: { planCode: 'STARTER' },
      customer: 'cus_teste_1',
      subscription: 'sub_teste_1',
      payment_status: 'no_payment_required',
    });
    await syncSubscriptionFromStripeEvent(trialEvent);
    subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('TRIALING');
    expect(subscription.trialEndsAt).toEqual(new Date((NOW_SECONDS + 7 * 86_400) * 1000));
    expect(subscription.stripeSubscriptionId).toBe('sub_teste_1');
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
    // subscription criada em trialing (checkout com trial de 7 dias).
    const trialingEvent = makeEvent(
      'customer.subscription.updated',
      makeSubscription({
        id: 'sub_teste_trial',
        status: 'trialing',
        metadata: { tenantId, planCode: 'STARTER' },
        trial_end: NOW_SECONDS + 7 * 86_400,
      }),
    );
    await syncSubscriptionFromStripeEvent(trialingEvent);
    let subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('TRIALING');
    expect(subscription.trialEndsAt).toEqual(new Date((NOW_SECONDS + 7 * 86_400) * 1000));

    // A fatura de US$0 do dia 0 dispara invoice.paid — sem o guard (por
    // VALOR da fatura) viraria ACTIVE e confirmaria comissão indevidamente.
    // Fica TRIALING.
    const trialInvoice = makeEvent('invoice.paid', { customer: 'cus_teste_1', amount_due: 0 });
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
        trial_end: NOW_SECONDS + 7 * 86_400, // o objeto mantém o valor antigo
      }),
    );
    await syncSubscriptionFromStripeEvent(activeEvent);
    subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('ACTIVE');
    expect(subscription.trialEndsAt).toBeNull();
  });

  it('invoice.paid da 1ª cobrança REAL com o banco ainda TRIALING (race do fim do trial) → ACTIVE', async () => {
    // Estado como o webhook deixa no checkout com trial: TRIALING + trial
    // ativo. A fatura de valor real pode chegar ANTES do
    // customer.subscription.updated — o guard por valor processa do mesmo
    // jeito: transiciona, zera o trialEndsAt e confirma a comissão.
    await prisma.subscription.update({
      where: { tenantId },
      data: {
        status: 'TRIALING',
        stripeSubscriptionId: 'sub_teste_1',
        stripeCustomerId: 'cus_teste_1',
        trialEndsAt: new Date((NOW_SECONDS + 7 * 86_400) * 1000),
      },
    });

    const firstRealInvoice = makeEvent('invoice.paid', {
      customer: 'cus_teste_1',
      amount_due: 4900,
    });
    await syncSubscriptionFromStripeEvent(firstRealInvoice);

    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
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
      payment_status: 'paid',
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
    // enviaram 3 — o checkout pago (1º teste), o retry do teste de
    // idempotência e a 1ª fatura real do race pós-trial (invoice.paid com
    // o banco ainda TRIALING). O checkout com trial não envia nada na hora.
    await waitForEmailLogCount('SUBSCRIPTION_CREATED', 3);

    stripeMock.subscriptions.retrieve.mockResolvedValue(
      makeSubscription({ metadata: { tenantId, planCode: 'STARTER' } }),
    );

    const event = makeEvent('checkout.session.completed', {
      mode: 'subscription',
      client_reference_id: tenantId,
      metadata: { planCode: 'STARTER' },
      customer: 'cus_teste_1',
      subscription: 'sub_teste_1',
      payment_status: 'paid',
    });

    await syncSubscriptionFromStripeEvent(event);
    await waitForEmailLogCount('SUBSCRIPTION_CREATED', 4);

    const log = await lastEmailLog('SUBSCRIPTION_CREATED');
    expect(log.to).toBe(OWNER_EMAIL);
    expect(log.userId).toBe(ownerUserId);
    expect(log.subject).toBe('Assinatura confirmada — smartatende');
    // Mailer ausente no teste: degradação honesta gravada (sem fila/rede).
    expect(log.status).toBe('NOT_CONFIGURED');

    // Replay do MESMO evento → ack sem novo e-mail (nada a esperar: o
    // replay não dispara helper algum, então a contagem fica estável).
    await syncSubscriptionFromStripeEvent(event);
    expect(await emailLogCount('SUBSCRIPTION_CREATED')).toBe(4);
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
    // Baselines: 1 RENEWED (describe anterior) e 4 CREATED (os checkouts
    // do arquivo + o race pós-trial). Estado atual: PAST_DUE (teste
    // anterior).
    await waitForEmailLogCount('SUBSCRIPTION_RENEWED', 1);
    await waitForEmailLogCount('SUBSCRIPTION_CREATED', 4);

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
    await waitForEmailLogCount('SUBSCRIPTION_CREATED', 5);

    // ACTIVE → pago repetido: NENHUM e-mail novo (o checkout já avisou).
    const paidAgain = makeEvent('invoice.paid', { customer: 'cus_teste_1' });
    await syncSubscriptionFromStripeEvent(paidAgain);
    expect(await emailLogCount('SUBSCRIPTION_RENEWED')).toBe(2);
    expect(await emailLogCount('SUBSCRIPTION_CREATED')).toBe(5);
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

describe('cartões salvos e pagar agora (Fase 11)', () => {
  const CUSTOMER_ID = 'cus_teste_1';

  function makeCard(id = 'pm_teste_1', customer = CUSTOMER_ID) {
    return {
      id,
      customer,
      type: 'card',
      card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 },
    };
  }

  function makeCustomer(defaultPm: string | null = null) {
    return { id: CUSTOMER_ID, invoice_settings: { default_payment_method: defaultPm } };
  }

  it('listTenantCards: bandeira/últimos dígitos e padrão do customer', async () => {
    stripeMock.paymentMethods.list.mockResolvedValue({
      data: [makeCard('pm_1'), makeCard('pm_2')],
    });
    stripeMock.customers.retrieve.mockResolvedValue(makeCustomer('pm_1'));

    const cards = await listTenantCards(CUSTOMER_ID);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toEqual({
      id: 'pm_1',
      brand: 'visa',
      last4: '4242',
      expMonth: 12,
      expYear: 2030,
      isDefault: true,
    });
    expect(cards[1]!.isDefault).toBe(false);
  });

  it('createSetupIntent: off-session para o customer do tenant', async () => {
    stripeMock.setupIntents.create.mockResolvedValue({ client_secret: 'seti_secret_1' });
    const result = await createSetupIntent(CUSTOMER_ID);
    expect(result).toEqual({ clientSecret: 'seti_secret_1' });
    expect(stripeMock.setupIntents.create).toHaveBeenCalledWith({
      customer: CUSTOMER_ID,
      payment_method_types: ['card'],
      usage: 'off_session',
      // allow_redisplay 'always': o cartão salvo aparece no Checkout.
      payment_method_data: { type: 'card', allow_redisplay: 'always' },
    });
  });

  it('finalizeCardSetup: SetupIntent de OUTRO customer → erro honesto, nada muda', async () => {
    stripeMock.setupIntents.retrieve.mockResolvedValue({
      customer: 'cus_outro',
      status: 'succeeded',
      payment_method: 'pm_1',
    });

    await expect(finalizeCardSetup(CUSTOMER_ID, 'seti_1')).rejects.toThrow(CardSetupError);
    expect(stripeMock.customers.retrieve).not.toHaveBeenCalled();
    expect(stripeMock.customers.update).not.toHaveBeenCalled();
  });

  it('finalizeCardSetup: primeiro cartão vira o padrão do customer', async () => {
    stripeMock.setupIntents.retrieve.mockResolvedValue({
      customer: CUSTOMER_ID,
      status: 'succeeded',
      payment_method: 'pm_1',
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.customers.retrieve.mockResolvedValue(makeCustomer(null));
    stripeMock.customers.update.mockResolvedValue(makeCustomer('pm_1'));

    const result = await finalizeCardSetup(CUSTOMER_ID, 'seti_1');
    expect(result.becameDefault).toBe(true);
    expect(result.card.id).toBe('pm_1');
    expect(stripeMock.customers.update).toHaveBeenCalledWith(CUSTOMER_ID, {
      invoice_settings: { default_payment_method: 'pm_1' },
    });
  });

  it('setDefaultCard: atualiza o customer E a assinatura da Stripe', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_2'));
    stripeMock.customers.update.mockResolvedValue(makeCustomer('pm_2'));

    await setDefaultCard(CUSTOMER_ID, 'pm_2');
    expect(stripeMock.customers.update).toHaveBeenCalledWith(CUSTOMER_ID, {
      invoice_settings: { default_payment_method: 'pm_2' },
    });
    // Sem este update, a renovação seguiria cobrando o cartão do checkout.
    expect(stripeMock.subscriptions.update).toHaveBeenCalledWith('sub_teste_1', {
      default_payment_method: 'pm_2',
    });
  });

  it('detachCard: BLOQUEIA remover o padrão de uma assinatura ativa', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.customers.retrieve.mockResolvedValue(makeCustomer('pm_1'));

    await expect(detachCard(CUSTOMER_ID, 'pm_1')).rejects.toThrow(DefaultCardBlockedError);
    expect(stripeMock.paymentMethods.detach).not.toHaveBeenCalled();
  });

  it('detachCard: cartão não-padrão é removido; padrão órfão limpa o apontador', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'CANCELED', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_2'));
    stripeMock.customers.retrieve.mockResolvedValue(makeCustomer('pm_1'));
    stripeMock.paymentMethods.detach.mockResolvedValue({ id: 'pm_2' });

    await detachCard(CUSTOMER_ID, 'pm_2');
    expect(stripeMock.paymentMethods.detach).toHaveBeenCalledWith('pm_2');
    expect(stripeMock.customers.update).not.toHaveBeenCalled();

    // Padrão removido sem assinatura ativa: apontador vira vazio.
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    await detachCard(CUSTOMER_ID, 'pm_1');
    expect(stripeMock.customers.update).toHaveBeenCalledWith(CUSTOMER_ID, {
      invoice_settings: { default_payment_method: '' },
    });
  });

  it('payNowWithCard: sem assinatura na Stripe → NO_SUBSCRIPTION', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { stripeSubscriptionId: null },
    });
    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({ ok: false, code: 'NO_SUBSCRIPTION', message: expect.any(String) });
    expect(stripeMock.paymentMethods.retrieve).not.toHaveBeenCalled();
  });

  it('payNowWithCard: cartão de outro customer → FOREIGN_CARD', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'TRIALING', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1', 'cus_outro'));

    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({ ok: false, code: 'FOREIGN_CARD', message: expect.any(String) });
    expect(stripeMock.subscriptions.update).not.toHaveBeenCalled();
  });

  it('payNowWithCard: TRIALING encerra o trial e a fatura paga confirma', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'TRIALING', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.subscriptions.update.mockResolvedValue({ latest_invoice: 'in_teste_1' });
    stripeMock.invoices.retrieve.mockResolvedValue({ id: 'in_teste_1', status: 'paid' });

    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({ ok: true });
    expect(stripeMock.subscriptions.update).toHaveBeenCalledWith(
      'sub_teste_1',
      {
        trial_end: 'now',
        proration_behavior: 'none',
        default_payment_method: 'pm_1',
      },
      { idempotencyKey: 'trial-end:sub_teste_1' },
    );
  });

  it('payNowWithCard: TRIALING com cobrança recusada → DECLINED em pt-BR', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'TRIALING', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.subscriptions.update.mockResolvedValue({ latest_invoice: 'in_teste_1' });
    stripeMock.invoices.retrieve.mockResolvedValue({
      id: 'in_teste_1',
      status: 'open',
      payments: {
        data: [
          {
            is_default: true,
            status: 'open',
            payment: {
              type: 'payment_intent',
              payment_intent: {
                last_payment_error: { code: 'card_declined', decline_code: 'insufficient_funds' },
              },
            },
          },
        ],
      },
    });

    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({
      ok: false,
      code: 'DECLINED',
      message: 'Saldo insuficiente neste cartão.',
    });
  });

  it('payNowWithCard: StripeCardError no update do trial → DECLINED mapeado', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'TRIALING', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    const cardError = new stripeMock.StripeCardError('declined');
    cardError.decline_code = 'expired_card';
    stripeMock.subscriptions.update.mockRejectedValue(cardError);

    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({ ok: false, code: 'DECLINED', message: 'Este cartão está vencido.' });
  });

  it('payNowWithCard: trial já encerrado (race) → quita a fatura aberta', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'PAST_DUE', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.subscriptions.update.mockRejectedValue(
      new stripeMock.StripeInvalidRequestError('trial already ended'),
    );
    stripeMock.invoices.list.mockResolvedValue({
      data: [{ id: 'in_race_1', status: 'open' }],
    });
    stripeMock.invoices.pay.mockResolvedValue({ id: 'in_race_1', status: 'paid' });

    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({ ok: true });
    expect(stripeMock.invoices.pay).toHaveBeenCalledWith(
      'in_race_1',
      { payment_method: 'pm_1', off_session: true },
      { idempotencyKey: 'pay-now:in_race_1:pm_1:1' },
    );
  });

  it('payNowWithCard: fatura recusada no invoices.pay → DECLINED em pt-BR', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'PAST_DUE', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.invoices.list.mockResolvedValue({
      data: [{ id: 'in_recusa_1', status: 'open' }],
    });
    const cardError = new stripeMock.StripeCardError('declined');
    cardError.code = 'incorrect_cvc';
    stripeMock.invoices.pay.mockRejectedValue(cardError);

    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({
      ok: false,
      code: 'DECLINED',
      message: 'Código de segurança (CVC) incorreto.',
    });
  });

  it('payNowWithCard: clique duplo — pay erra, mas a fatura já está paga (idempotente)', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'PAST_DUE', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.invoices.list.mockResolvedValue({
      data: [{ id: 'in_duplo_1', status: 'open' }],
    });
    stripeMock.invoices.pay.mockRejectedValue(new Error('invoice already paid'));
    stripeMock.invoices.retrieve.mockResolvedValue({ id: 'in_duplo_1', status: 'paid' });

    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({ ok: true });
  });

  it('payNowWithCard: sem fatura aberta → NOTHING_TO_PAY (nunca inventa cobrança)', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: 'sub_teste_1' },
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.invoices.list.mockResolvedValue({ data: [] });

    const result = await payNowWithCard(tenantId, 'pm_1');
    expect(result).toEqual({ ok: false, code: 'NOTHING_TO_PAY', message: expect.any(String) });
    expect(stripeMock.invoices.pay).not.toHaveBeenCalled();
  });
});

describe('cancelamento no fim do período (Configurações)', () => {
  it('sem stripeSubscriptionId → NO_SUBSCRIPTION (sem chamada à Stripe)', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: null, cancelAtPeriodEnd: false },
    });
    const result = await setSubscriptionCancellationAtPeriodEnd(tenantId, true);
    expect(result).toEqual({ ok: false, code: 'NO_SUBSCRIPTION', message: expect.any(String) });
    expect(stripeMock.subscriptions.update).not.toHaveBeenCalled();
  });

  it('agenda o cancelamento: update na Stripe + flag persistido no banco na hora', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: 'sub_teste_1', cancelAtPeriodEnd: false },
    });
    stripeMock.subscriptions.update.mockResolvedValue(
      makeSubscription({ cancel_at_period_end: true }),
    );

    const result = await setSubscriptionCancellationAtPeriodEnd(tenantId, true);
    expect(result).toEqual({ ok: true, cancelAtPeriodEnd: true });
    expect(stripeMock.subscriptions.update).toHaveBeenCalledWith('sub_teste_1', {
      cancel_at_period_end: true,
    });
    // Coração do requisito: o flag não espera o webhook.
    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.cancelAtPeriodEnd).toBe(true);
  });

  it('desfaz o cancelamento: flag volta a false na Stripe e no banco', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: 'sub_teste_1', cancelAtPeriodEnd: true },
    });
    stripeMock.subscriptions.update.mockResolvedValue(
      makeSubscription({ cancel_at_period_end: false }),
    );

    const result = await setSubscriptionCancellationAtPeriodEnd(tenantId, false);
    expect(result).toEqual({ ok: true, cancelAtPeriodEnd: false });
    expect(stripeMock.subscriptions.update).toHaveBeenCalledWith('sub_teste_1', {
      cancel_at_period_end: false,
    });
    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.cancelAtPeriodEnd).toBe(false);
  });

  it('status CANCELED → NOT_ACTIVE (sem chamada à Stripe)', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'CANCELED', stripeSubscriptionId: 'sub_teste_1', cancelAtPeriodEnd: false },
    });
    const result = await setSubscriptionCancellationAtPeriodEnd(tenantId, true);
    expect(result).toEqual({ ok: false, code: 'NOT_ACTIVE', message: expect.any(String) });
    expect(stripeMock.subscriptions.update).not.toHaveBeenCalled();
  });

  it('já agendado → ALREADY_SCHEDULED (duplo clique, idempotente)', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'TRIALING', stripeSubscriptionId: 'sub_teste_1', cancelAtPeriodEnd: true },
    });
    const result = await setSubscriptionCancellationAtPeriodEnd(tenantId, true);
    expect(result).toEqual({ ok: false, code: 'ALREADY_SCHEDULED', message: expect.any(String) });
    expect(stripeMock.subscriptions.update).not.toHaveBeenCalled();
  });

  it('desfazer sem agendamento → NOT_SCHEDULED', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: 'sub_teste_1', cancelAtPeriodEnd: false },
    });
    const result = await setSubscriptionCancellationAtPeriodEnd(tenantId, false);
    expect(result).toEqual({ ok: false, code: 'NOT_SCHEDULED', message: expect.any(String) });
    expect(stripeMock.subscriptions.update).not.toHaveBeenCalled();
  });

  it('subscription já encerrada na Stripe (race com deleted) → NOT_ACTIVE', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: 'sub_teste_1', cancelAtPeriodEnd: false },
    });
    stripeMock.subscriptions.update.mockRejectedValue(
      new stripeMock.StripeInvalidRequestError('No such subscription'),
    );

    const result = await setSubscriptionCancellationAtPeriodEnd(tenantId, true);
    expect(result).toEqual({ ok: false, code: 'NOT_ACTIVE', message: expect.any(String) });
  });

  it('erro genérico da Stripe → propaga (a action devolve a mensagem genérica)', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: 'sub_teste_1', cancelAtPeriodEnd: false },
    });
    stripeMock.subscriptions.update.mockRejectedValue(new Error('stripe down'));

    await expect(setSubscriptionCancellationAtPeriodEnd(tenantId, true)).rejects.toThrow(
      'stripe down',
    );
  });

  it('webhook updated com cancel_at_period_end persiste o flag (idempotência pós-action)', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'ACTIVE', stripeSubscriptionId: 'sub_teste_1', cancelAtPeriodEnd: false },
    });
    const event = makeEvent(
      'customer.subscription.updated',
      makeSubscription({
        id: 'sub_teste_1',
        status: 'active',
        cancel_at_period_end: true,
        metadata: { tenantId, planCode: 'STARTER' },
      }),
    );
    await syncSubscriptionFromStripeEvent(event);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.cancelAtPeriodEnd).toBe(true);
  });
});

describe('refreshSubscriptionFromStripe (auto-cura sem webhook)', () => {
  /** Linha com vínculo Stripe, ACTIVE e com updatedAt ENVELHECIDO. */
  async function seedStaleActiveRow(subscriptionId: string): Promise<void> {
    await prisma.subscription.upsert({
      where: { tenantId },
      create: {
        tenantId,
        planId: starterId,
        status: 'ACTIVE',
        stripeSubscriptionId: subscriptionId,
      },
      update: {
        planId: starterId,
        status: 'ACTIVE',
        stripeSubscriptionId: subscriptionId,
        canceledAt: null,
        trialEndsAt: null,
      },
    });
    // @updatedAt impede setar o passado via update normal — SQL direto.
    await prisma.$executeRawUnsafe(
      `UPDATE "Subscription" SET "updatedAt" = now() - interval '15 minutes' WHERE "tenantId" = '${tenantId}'`,
    );
  }

  it('linha velha: retrieve cancelado na Stripe vira CANCELED no banco', async () => {
    await seedStaleActiveRow('sub_sync_1');
    stripeMock.subscriptions.retrieve.mockResolvedValue(
      makeSubscription({ id: 'sub_sync_1', status: 'canceled' }),
    );

    await refreshSubscriptionFromStripe(tenantId);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.status).toBe('CANCELED');
    expect(row.canceledAt).not.toBeNull();
    expect(stripeMock.subscriptions.retrieve).toHaveBeenCalledWith('sub_sync_1');
  });

  it('linha recém-atualizada: throttle impede o retrieve (economia de API)', async () => {
    await seedStaleActiveRow('sub_sync_2');
    stripeMock.subscriptions.retrieve.mockResolvedValue(
      makeSubscription({ id: 'sub_sync_2', status: 'active' }),
    );
    await refreshSubscriptionFromStripe(tenantId); // sincroniza E re-atualiza updatedAt
    stripeMock.subscriptions.retrieve.mockClear();

    await refreshSubscriptionFromStripe(tenantId); // 2ª chamada: dentro do throttle

    expect(stripeMock.subscriptions.retrieve).not.toHaveBeenCalled();
  });

  it('retrieve 404 (subscription apagada sem evento) conta como cancelamento', async () => {
    await seedStaleActiveRow('sub_sync_3');
    stripeMock.subscriptions.retrieve.mockRejectedValueOnce(
      Object.assign(new Error('No such subscription'), { statusCode: 404 }),
    );

    await refreshSubscriptionFromStripe(tenantId);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.status).toBe('CANCELED');
  });

  it('sem stripeSubscriptionId (demo/seed) não consulta a Stripe', async () => {
    await prisma.subscription.upsert({
      where: { tenantId },
      create: { tenantId, planId: starterId, status: 'ACTIVE', stripeSubscriptionId: null },
      update: { planId: starterId, status: 'ACTIVE', stripeSubscriptionId: null },
    });

    await refreshSubscriptionFromStripe(tenantId);

    expect(stripeMock.subscriptions.retrieve).not.toHaveBeenCalled();
  });
});

describe('admin: desativar plano cancela assinaturas ativas', () => {
  let adminPlanId = '';
  let adminTenantId = '';

  beforeEach(async () => {
    const plan = await prisma.plan.create({
      data: { code: `TEMP-${runId}`, name: 'Plano Temp', priceCents: 100, limits: {} },
    });
    adminPlanId = plan.id;
    const tenant = await prisma.tenant.create({
      data: { slug: `adm-${runId}`, name: 'Admin Tenant', planId: adminPlanId },
    });
    adminTenantId = tenant.id;
  });

  afterEach(async () => {
    await prisma.subscription.deleteMany({ where: { tenantId: adminTenantId } });
    await prisma.auditLog.deleteMany({
      where: {
        action: { in: ['admin.plan_deactivated', 'admin.plan_updated'] },
        metadata: { path: ['planId'], equals: adminPlanId },
      },
    });
    await prisma.tenant.deleteMany({ where: { id: adminTenantId } });
    await prisma.plan.deleteMany({ where: { id: adminPlanId } });
  });

  it('ativo → inativo: cancela na Stripe, marca CANCELED no banco e conta no retorno', async () => {
    await prisma.subscription.create({
      data: {
        tenantId: adminTenantId,
        planId: adminPlanId,
        status: 'ACTIVE',
        stripeSubscriptionId: 'sub_admin_1',
      },
    });
    stripeMock.subscriptions.cancel.mockResolvedValue({ id: 'sub_admin_1' });

    const result = await adminUpdatePlan({
      planId: adminPlanId,
      active: false,
      adminUserId: ownerUserId,
    });

    expect(result).toEqual({ status: 'ok', cancelledSubscriptions: 1 });
    expect(stripeMock.subscriptions.cancel).toHaveBeenCalledWith('sub_admin_1');
    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: adminTenantId } });
    expect(row.status).toBe('CANCELED');
    expect(row.canceledAt).not.toBeNull();
    // A contagem da listagem reflete o corte (0 assinaturas ativas agora).
    const listed = await listAdminPlans();
    expect(listed.find((plan) => plan.id === adminPlanId)?._count.subscriptions).toBe(0);
  });

  it('falha no cancelamento da Stripe NÃO impede o corte local (banco manda no gate)', async () => {
    await prisma.subscription.create({
      data: { tenantId: adminTenantId, planId: adminPlanId, status: 'TRIALING' },
    });
    stripeMock.subscriptions.cancel.mockRejectedValue(new Error('rede caiu'));

    const result = await adminUpdatePlan({
      planId: adminPlanId,
      active: false,
      adminUserId: ownerUserId,
    });

    expect(result).toEqual({ status: 'ok', cancelledSubscriptions: 1 });
    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: adminTenantId } });
    expect(row.status).toBe('CANCELED');
  });

  it('plano sem assinaturas ativas: nada a cancelar; reativar NÃO ressuscita assinatura cancelada', async () => {
    const first = await adminUpdatePlan({
      planId: adminPlanId,
      active: false,
      adminUserId: ownerUserId,
    });
    expect(first).toEqual({ status: 'ok', cancelledSubscriptions: 0 });
    expect(stripeMock.subscriptions.cancel).not.toHaveBeenCalled();

    // Reativar devolve o plano ao catálogo; assinaturas seguem como estão.
    const second = await adminUpdatePlan({
      planId: adminPlanId,
      active: true,
      adminUserId: ownerUserId,
    });
    expect(second).toEqual({ status: 'ok', cancelledSubscriptions: 0 });
    const plan = await prisma.plan.findUniqueOrThrow({ where: { id: adminPlanId } });
    expect(plan.active).toBe(true);
  });
});

/** Conexão WhatsApp de teste (phoneNumberId é @unique no banco). */
async function createTestConnection(
  tId: string,
  opts: { phone: string; status: 'ACTIVE' | 'PENDING_VERIFICATION'; verified: boolean },
): Promise<string> {
  const connection = await prisma.whatsAppConnection.create({
    data: {
      tenantId: tId,
      phoneNumberId: opts.phone,
      businessAccountId: 'waba_test',
      accessTokenEncrypted: 'enc',
      verifyTokenHash: 'hash',
      status: opts.status,
      ...(opts.verified ? { webhookVerifiedAt: new Date() } : {}),
    },
  });
  return connection.id;
}

describe('cancelamento pausa a integração WhatsApp (cascata)', () => {
  it('auto-cura: retrieve cancelado pausa conexões ACTIVE e PENDING do tenant', async () => {
    await prisma.subscription.upsert({
      where: { tenantId },
      create: {
        tenantId,
        planId: starterId,
        status: 'ACTIVE',
        stripeSubscriptionId: 'sub_pause_1',
      },
      update: {
        planId: starterId,
        status: 'ACTIVE',
        stripeSubscriptionId: 'sub_pause_1',
        canceledAt: null,
      },
    });
    await prisma.$executeRawUnsafe(
      `UPDATE "Subscription" SET "updatedAt" = now() - interval '15 minutes' WHERE "tenantId" = '${tenantId}'`,
    );
    const activeConn = await createTestConnection(tenantId, {
      phone: `55${runId.replace(/-/g, '')}01`,
      status: 'ACTIVE',
      verified: true,
    });
    const pendingConn = await createTestConnection(tenantId, {
      phone: `55${runId.replace(/-/g, '')}02`,
      status: 'PENDING_VERIFICATION',
      verified: false,
    });
    stripeMock.subscriptions.retrieve.mockResolvedValue(
      makeSubscription({ id: 'sub_pause_1', status: 'canceled' }),
    );

    await refreshSubscriptionFromStripe(tenantId);

    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.status).toBe('CANCELED');
    const connections = await prisma.whatsAppConnection.findMany({
      where: { id: { in: [activeConn, pendingConn] } },
    });
    expect(connections.every((c) => c.status === 'PAUSED')).toBe(true);
  });

  it('reativação (evento de update) religa no estado anterior: verificada → ACTIVE, pendente → PENDING', async () => {
    // Linha CANCELED do teste anterior; conexões pausadas nele.
    const verified = await prisma.whatsAppConnection.findFirstOrThrow({
      where: { tenantId, status: 'PAUSED', webhookVerifiedAt: { not: null } },
    });
    const unverified = await prisma.whatsAppConnection.findFirstOrThrow({
      where: { tenantId, status: 'PAUSED', webhookVerifiedAt: null },
    });

    const event = makeEvent('customer.subscription.updated', {
      ...makeSubscription({ id: 'sub_pause_2', status: 'active' }),
      metadata: { tenantId },
    });
    const result = await syncSubscriptionFromStripeEvent(event);

    expect(result).toEqual({ handled: true, replayed: false });
    expect(
      (await prisma.whatsAppConnection.findUniqueOrThrow({ where: { id: verified.id } })).status,
    ).toBe('ACTIVE');
    expect(
      (await prisma.whatsAppConnection.findUniqueOrThrow({ where: { id: unverified.id } })).status,
    ).toBe('PENDING_VERIFICATION');
  });
});

describe('recompra: tela de sucesso sincroniza mesmo com o webhook fora do ar', () => {
  it('linha CANCELED + conexões pausadas → sessão completa religa acesso E conexões', async () => {
    // Estado pós-cancelamento: linha CANCELED com vínculo antigo e
    // conexões pausadas — o cenário real de quem cancelou e recomprou.
    await prisma.subscription.update({
      where: { tenantId },
      data: {
        status: 'CANCELED',
        canceledAt: new Date(),
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
      },
    });
    await prisma.$executeRawUnsafe(
      `UPDATE "Subscription" SET "updatedAt" = now() - interval '15 minutes' WHERE "tenantId" = '${tenantId}'`,
    );
    const connections = await prisma.whatsAppConnection.findMany({ where: { tenantId } });
    expect(connections.length).toBeGreaterThan(0);
    for (const c of connections) {
      if (c.status !== 'PAUSED') {
        await prisma.whatsAppConnection.update({
          where: { id: c.id },
          data: { status: 'PAUSED' },
        });
      }
    }

    const session = {
      id: 'cs_resub_1',
      mode: 'subscription',
      status: 'complete',
      payment_status: 'no_payment_required',
      client_reference_id: tenantId,
      subscription: 'sub_resub_1',
      customer: 'cus_resub_1',
      metadata: {},
    } as unknown as Parameters<typeof applyCheckoutSessionState>[0];
    stripeMock.subscriptions.retrieve.mockResolvedValue(
      makeSubscription({ id: 'sub_resub_1', status: 'trialing' }),
    );

    const applied = await applyCheckoutSessionState(session);

    expect(applied).toBe(true);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(row.status).toBe('TRIALING');
    expect(row.stripeSubscriptionId).toBe('sub_resub_1');
    const after = await prisma.whatsAppConnection.findMany({ where: { tenantId } });
    for (const c of after) {
      if (c.webhookVerifiedAt) expect(c.status).toBe('ACTIVE');
      else expect(c.status).toBe('PENDING_VERIFICATION');
    }
  });

  it('sessão sem tenant/subscription mapeáveis não mexe em nada', async () => {
    const session = {
      id: 'cs_resub_2',
      mode: 'subscription',
      status: 'complete',
      payment_status: 'paid',
      client_reference_id: null,
      subscription: null,
      metadata: {},
    } as unknown as Parameters<typeof applyCheckoutSessionState>[0];

    const applied = await applyCheckoutSessionState(session);

    expect(applied).toBe(false);
    expect(stripeMock.subscriptions.retrieve).not.toHaveBeenCalled();
  });
});

describe('admin: desativar plano pausa a integração WhatsApp', () => {
  let adminPlanId = '';
  let adminTenantId = '';

  beforeEach(async () => {
    const plan = await prisma.plan.create({
      data: { code: `TEMP2-${runId}`, name: 'Plano Temp 2', priceCents: 100, limits: {} },
    });
    adminPlanId = plan.id;
    const tenant = await prisma.tenant.create({
      data: { slug: `adm2-${runId}`, name: 'Admin Tenant 2', planId: adminPlanId },
    });
    adminTenantId = tenant.id;
  });

  afterEach(async () => {
    await prisma.whatsAppConnection.deleteMany({ where: { tenantId: adminTenantId } });
    await prisma.subscription.deleteMany({ where: { tenantId: adminTenantId } });
    await prisma.auditLog.deleteMany({
      where: {
        action: { in: ['admin.plan_deactivated', 'admin.plan_updated'] },
        metadata: { path: ['planId'], equals: adminPlanId },
      },
    });
    await prisma.tenant.deleteMany({ where: { id: adminTenantId } });
    await prisma.plan.deleteMany({ where: { id: adminPlanId } });
  });

  it('desativar plano pausa a conexão WhatsApp do tenant junto com o corte', async () => {
    await prisma.subscription.create({
      data: { tenantId: adminTenantId, planId: adminPlanId, status: 'ACTIVE' },
    });
    const connId = await createTestConnection(adminTenantId, {
      phone: `55${runId.replace(/-/g, '')}03`,
      status: 'ACTIVE',
      verified: true,
    });

    const result = await adminUpdatePlan({
      planId: adminPlanId,
      active: false,
      adminUserId: ownerUserId,
    });

    expect(result).toEqual({ status: 'ok', cancelledSubscriptions: 1 });
    const connection = await prisma.whatsAppConnection.findUniqueOrThrow({ where: { id: connId } });
    expect(connection.status).toBe('PAUSED');
  });
});

describe('admin: cancelar assinatura individual (adminCancelSubscription)', () => {
  let cancelTenantId = '';
  let cancelSubId = '';

  beforeEach(async () => {
    const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
    const tenant = await prisma.tenant.create({
      data: { slug: `cancel-${runId}`, name: 'Cancel Tenant', planId: plan.id },
    });
    cancelTenantId = tenant.id;
    const sub = await prisma.subscription.create({
      data: {
        tenantId: tenant.id,
        planId: plan.id,
        status: 'ACTIVE',
        stripeSubscriptionId: 'sub_cancel_1',
      },
    });
    cancelSubId = sub.id;
  });

  afterEach(async () => {
    await prisma.whatsAppConnection.deleteMany({ where: { tenantId: cancelTenantId } });
    await prisma.auditLog.deleteMany({ where: { tenantId: cancelTenantId } });
    await prisma.subscription.deleteMany({ where: { tenantId: cancelTenantId } });
    await prisma.tenant.deleteMany({ where: { id: cancelTenantId } });
  });

  it('cancela na Stripe, marca CANCELED, pausa a conexão e audita', async () => {
    const connId = await createTestConnection(cancelTenantId, {
      phone: `55${runId.replace(/-/g, '')}04`,
      status: 'ACTIVE',
      verified: true,
    });
    stripeMock.subscriptions.cancel.mockResolvedValue({ id: 'sub_cancel_1' });

    const result = await adminCancelSubscription({
      subscriptionId: cancelSubId,
      adminUserId: ownerUserId,
    });

    expect(result).toEqual({ status: 'ok', pausedConnections: 1, stripeCancelled: true });
    expect(stripeMock.subscriptions.cancel).toHaveBeenCalledWith('sub_cancel_1');
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: cancelSubId } });
    expect(row.status).toBe('CANCELED');
    expect(row.canceledAt).not.toBeNull();
    expect(row.cancelAtPeriodEnd).toBe(false);
    const connection = await prisma.whatsAppConnection.findUniqueOrThrow({ where: { id: connId } });
    expect(connection.status).toBe('PAUSED');
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'admin.subscription_cancelled', tenantId: cancelTenantId },
    });
    expect(audit).not.toBeNull();
  });

  it('falha no cancelamento da Stripe NÃO impede o corte local nem a pausa', async () => {
    stripeMock.subscriptions.cancel.mockRejectedValue(new Error('rede caiu'));

    const result = await adminCancelSubscription({
      subscriptionId: cancelSubId,
      adminUserId: ownerUserId,
    });

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('esperava status ok');
    expect(result.stripeCancelled).toBe(false);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: cancelSubId } });
    expect(row.status).toBe('CANCELED');
  });

  it('inexistente → not_found; já cancelada → not_cancellable', async () => {
    const missing = await adminCancelSubscription({
      subscriptionId: '00000000-0000-4000-8000-000000000000',
      adminUserId: ownerUserId,
    });
    expect(missing).toEqual({ status: 'not_found' });

    await prisma.subscription.update({
      where: { id: cancelSubId },
      data: { status: 'CANCELED' },
    });
    const already = await adminCancelSubscription({
      subscriptionId: cancelSubId,
      adminUserId: ownerUserId,
    });
    expect(already).toEqual({ status: 'not_cancellable' });
    expect(stripeMock.subscriptions.cancel).not.toHaveBeenCalled();
  });
});
