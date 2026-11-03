/**
 * Anti cobrança duplicada (mensalidade cobrada UMA vez por competência):
 * cenário completo do spec §4.2 com Stripe mockada em nível de SDK (sem
 * rede) e banco REAL. Prova:
 * - falha → pagamento manual → webhook pago: nenhuma nova cobrança;
 * - payment_failed fora de ordem NÃO regride fatura quitada (sem PAST_DUE,
 *   sem e-mail);
 * - payment_failed obsoleto (Stripe já diz paga) é ignorado por completo;
 * - cobranças CONCORRENTES da mesma fatura: só uma passa (lease + CAS);
 * - a competência seguinte fica INTACTA (fatura nova, linha nova);
 * - void/estorno blindam a fatura e o estorno NUNCA re-cobra;
 * - 2ª assinatura viva na Stripe (banco atrasado) bloqueia novo checkout.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * Mocks: `server-only` (não-React) e o SDK `stripe` (vi.mock) — nada mais.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const stripeMock = vi.hoisted(() => ({
  subscriptions: { retrieve: vi.fn(), update: vi.fn(), cancel: vi.fn() },
  products: { create: vi.fn() },
  prices: { create: vi.fn() },
  customers: { create: vi.fn(), retrieve: vi.fn(), update: vi.fn() },
  checkout: { sessions: { create: vi.fn() } },
  paymentMethods: { retrieve: vi.fn() },
  invoices: { list: vi.fn(), retrieve: vi.fn(), pay: vi.fn() },
  invoicePayments: { list: vi.fn() },
  charges: { retrieve: vi.fn() },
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
    paymentMethods = stripeMock.paymentMethods;
    invoices = stripeMock.invoices;
    invoicePayments = stripeMock.invoicePayments;
    charges = stripeMock.charges;
  },
}));

import { prisma } from '@smartatende/database';
import {
  PlanChangeError,
  createCheckoutSession,
  syncSubscriptionFromStripeEvent,
} from '@/lib/billing/stripe';
import { payNowWithCard } from '@/lib/billing/payment-methods';

const runId = randomUUID().slice(0, 8);
const CUSTOMER_ID = `cus_dup_${runId}`;
const SUBSCRIPTION_ID = `sub_dup_${runId}`;
const NOW_SECONDS = Math.floor(Date.now() / 1000);
const PERIOD = 30 * 86_400;

let tenantId = '';
let starterId = '';
let ownerUserId = '';
let eventSeq = 0;

function makeEvent(
  type: string,
  object: unknown,
): { id: string; type: string; data: { object: unknown } } {
  eventSeq += 1;
  return { id: `evt_dup_${runId}_${eventSeq}`, type, data: { object } };
}

/** Fatura da API dahlia com a forma REAL que o espelho consome. */
function makeInvoice(partial: Record<string, unknown> = {}): Record<string, unknown> {
  const periodStart = (partial.period_start as number | undefined) ?? NOW_SECONDS;
  return {
    id: `in_${runId}_${eventSeq}`,
    object: 'invoice',
    status: 'open',
    customer: CUSTOMER_ID,
    parent: { subscription_details: { subscription: SUBSCRIPTION_ID } },
    created: periodStart,
    period_start: periodStart,
    period_end: periodStart + PERIOD,
    amount_due: 4900,
    currency: 'brl',
    due_date: periodStart + 3 * 86_400,
    status_transitions: { paid_at: null },
    payments: { data: [] },
    ...partial,
  };
}

function makeCard(pmId: string) {
  return { id: pmId, customer: CUSTOMER_ID, brand: 'visa', last4: '4242' };
}

async function emailCount(template: 'PAYMENT_FAILED'): Promise<number> {
  return prisma.emailLog.count({ where: { template, tenantId } });
}

/**
 * E-mails de pagamento são fire-and-forget por contrato (o webhook nunca
 * espera o envio) — o log pode chegar DEPOIS do retorno. Espera a
 * contagem ALCANÇAR o valor, drenando também os laggards dos testes
 * anteriores do arquivo (mesmo tenant).
 */
async function waitForEmailCount(count: number): Promise<void> {
  await vi.waitFor(
    async () => {
      expect(await emailCount('PAYMENT_FAILED')).toBe(count);
    },
    { timeout: 5_000, interval: 50 },
  );
}

/** Janela curta para um envio INDEVIDO (que não deveria existir) aparecer. */
async function settleEmails(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300));
}

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = `sk_test_dup_${runId}`;
  // Mailer AUSENTE de propósito (determinístico): EmailLog NOT_CONFIGURED.
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;

  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterId = starter.id;

  const tenant = await prisma.tenant.create({
    data: { slug: `dup-${runId}`, name: 'Dup Tenant', planId: starterId },
  });
  tenantId = tenant.id;
  await prisma.subscription.create({
    data: {
      tenantId,
      planId: starterId,
      status: 'ACTIVE',
      stripeCustomerId: CUSTOMER_ID,
      stripeSubscriptionId: SUBSCRIPTION_ID,
      currentPeriodStart: new Date(NOW_SECONDS * 1000),
      currentPeriodEnd: new Date((NOW_SECONDS + PERIOD) * 1000),
    },
  });
  // OWNER: destinatário dos e-mails de pagamento (sem ele os e-mails são
  // pulados antes do log — o teste de e-mail duplicado falharia por 0).
  const owner = await prisma.user.create({
    data: { email: `owner-dup-${runId}@teste.local`, name: 'Owner Dup' },
  });
  await prisma.userTenant.create({
    data: { userId: owner.id, tenantId, role: 'OWNER' },
  });
  ownerUserId = owner.id;
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.webhookEvent.deleteMany({
    where: { externalId: { startsWith: `evt_dup_${runId}` } },
  });
  await prisma.emailLog.deleteMany({ where: { tenantId } });
  await prisma.subscription.deleteMany({ where: { tenantId } });
  await prisma.userTenant.deleteMany({ where: { userId: ownerUserId } });
  await prisma.user.deleteMany({ where: { id: ownerUserId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  process.env.STRIPE_SECRET_KEY = undefined;
});

beforeEach(() => {
  stripeMock.subscriptions.retrieve.mockReset();
  stripeMock.subscriptions.update.mockReset();
  stripeMock.customers.create.mockReset();
  stripeMock.checkout.sessions.create.mockReset();
  stripeMock.paymentMethods.retrieve.mockReset();
  stripeMock.invoices.list.mockReset();
  stripeMock.invoices.retrieve.mockReset();
  stripeMock.invoices.pay.mockReset();
  stripeMock.invoicePayments.list.mockReset();
  stripeMock.charges.retrieve.mockReset();
});

describe('mensalidade cobrada UMA vez por competência (spec §4.2)', () => {
  it('falha → pagamento manual → pago no webhook → NADA re-cobra a competência', async () => {
    // 1. Dunning legítimo: fatura aberta + payment_failed → PAST_DUE.
    const failedInvoice = makeInvoice();
    await syncSubscriptionFromStripeEvent(makeEvent('invoice.payment_failed', failedInvoice));
    let subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('PAST_DUE');
    await waitForEmailCount(1);
    const failedEmails = await emailCount('PAYMENT_FAILED');
    expect(failedEmails).toBeGreaterThan(0);

    // Espelho reflete a competência REALMENTE aberta.
    let mirror = await prisma.billingInvoice.findUniqueOrThrow({
      where: { stripeInvoiceId: failedInvoice.id as string },
    });
    expect(mirror.status).toBe('OPEN');
    expect(mirror.periodStart).toEqual(new Date(NOW_SECONDS * 1000));

    // 2. Pagamento manual com o cartão escolhido (o usuário resolve).
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.invoices.list.mockResolvedValue({ data: [failedInvoice] });
    stripeMock.invoices.pay.mockResolvedValue({
      ...failedInvoice,
      status: 'paid',
      status_transitions: { paid_at: NOW_SECONDS + 60 },
    });
    const payResult = await payNowWithCard(tenantId, 'pm_1');
    expect(payResult).toEqual({ ok: true });
    expect(stripeMock.invoices.pay).toHaveBeenCalledTimes(1);
    expect(stripeMock.invoices.pay).toHaveBeenCalledWith(
      failedInvoice.id,
      { payment_method: 'pm_1', off_session: true },
      { idempotencyKey: `pay-now:${failedInvoice.id}:pm_1:1` },
    );

    // Espelho: PAGO na hora (sem esperar webhook) + lease liberado.
    mirror = await prisma.billingInvoice.findUniqueOrThrow({
      where: { stripeInvoiceId: failedInvoice.id as string },
    });
    expect(mirror.status).toBe('PAID');
    expect(mirror.paidAt).not.toBeNull();
    expect(mirror.chargeLeaseUntil).toBeNull();
    expect(mirror.attemptCount).toBe(1);

    // 3. Webhook invoice.paid confirma → ACTIVE (transição real).
    await syncSubscriptionFromStripeEvent(
      makeEvent('invoice.paid', {
        ...failedInvoice,
        status: 'paid',
        status_transitions: { paid_at: NOW_SECONDS + 60 },
      }),
    );
    subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('ACTIVE');

    // 4. "Rotina automática" + pagar de novo: a fatura já está paga na
    //    Stripe (autoridade) — NENHUMA cobrança nova é iniciada.
    stripeMock.invoices.list.mockResolvedValue({ data: [{ ...failedInvoice, status: 'paid' }] });
    const second = await payNowWithCard(tenantId, 'pm_1');
    expect(second).toEqual({ ok: false, code: 'NOTHING_TO_PAY', message: expect.any(String) });
    expect(stripeMock.invoices.pay).toHaveBeenCalledTimes(1); // segue 1

    // 5. payment_failed FORA DE ORDEM (chegou depois do pago): obsoleto —
    //    não regride ACTIVE, não reenvia e-mail, espelho continua PAID.
    const lateFailed = await syncSubscriptionFromStripeEvent(
      makeEvent('invoice.payment_failed', failedInvoice),
    );
    expect(lateFailed.handled).toBe(true);
    subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('ACTIVE');
    await settleEmails(); // janela para um envio indevido aparecer
    expect(await emailCount('PAYMENT_FAILED')).toBe(failedEmails); // sem e-mail novo
    mirror = await prisma.billingInvoice.findUniqueOrThrow({
      where: { stripeInvoiceId: failedInvoice.id as string },
    });
    expect(mirror.status).toBe('PAID');

    // 6. Replay do MESMO invoice.paid (id de evento novo — reenvio): ack
    //    idempotente, sem e-mail duplicado nem mudança de estado.
    const replay = await syncSubscriptionFromStripeEvent(
      makeEvent('invoice.paid', {
        ...failedInvoice,
        status: 'paid',
        status_transitions: { paid_at: NOW_SECONDS + 60 },
      }),
    );
    expect(replay.handled).toBe(true);
    subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('ACTIVE');
    expect(stripeMock.invoices.pay).toHaveBeenCalledTimes(1);

    // 7. Próxima competência: fatura NOVA do ciclo seguinte — linha nova,
    //    e a cobrança dela funciona (o passado não trava o futuro).
    const nextInvoice = makeInvoice({
      id: `in_next_${runId}`,
      period_start: NOW_SECONDS + PERIOD,
      period_end: NOW_SECONDS + 2 * PERIOD,
    });
    stripeMock.invoices.list.mockResolvedValue({ data: [nextInvoice] });
    stripeMock.invoices.pay.mockResolvedValue({ ...nextInvoice, status: 'paid' });
    const nextPay = await payNowWithCard(tenantId, 'pm_1');
    expect(nextPay).toEqual({ ok: true });
    expect(stripeMock.invoices.pay).toHaveBeenCalledWith(
      nextInvoice.id,
      { payment_method: 'pm_1', off_session: true },
      { idempotencyKey: `pay-now:${nextInvoice.id}:pm_1:1` },
    );
    const rows = await prisma.billingInvoice.findMany({ where: { tenantId } });
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.stripeInvoiceId === failedInvoice.id)?.status).toBe('PAID');
    expect(rows.find((r) => r.stripeInvoiceId === nextInvoice.id)?.status).toBe('PAID');
  });

  it('payment_failed obsoleto: Stripe (autoridade) já diz paga → ignorado ANTES de qualquer efeito', async () => {
    await prisma.subscription.update({ where: { tenantId }, data: { status: 'ACTIVE' } });
    // Competência PRÓPRIA (o espelho é único por tenant+competência).
    const invoice = makeInvoice({
      id: `in_obsoleto_${runId}`,
      period_start: NOW_SECONDS + 2 * PERIOD,
      period_end: NOW_SECONDS + 3 * PERIOD,
    });
    // O evento chega atrasado, mas a Stripe já tem a fatura PAGA.
    stripeMock.invoices.retrieve.mockResolvedValue({ ...invoice, status: 'paid' });
    // Baseline com o laggard do teste anterior já drenado (mesmo tenant).
    await waitForEmailCount(1);
    const beforeEmails = await emailCount('PAYMENT_FAILED');

    const result = await syncSubscriptionFromStripeEvent(
      makeEvent('invoice.payment_failed', invoice),
    );
    expect(result.handled).toBe(true);

    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('ACTIVE'); // NÃO regride para PAST_DUE
    await settleEmails(); // janela para um envio indevido aparecer
    expect(await emailCount('PAYMENT_FAILED')).toBe(beforeEmails); // NÃO reenvia
    // Espelho nem chega a nascer OPEN: o evento foi descartado inteiro.
    const mirror = await prisma.billingInvoice.findUnique({
      where: { stripeInvoiceId: invoice.id as string },
    });
    expect(mirror).toBeNull();
  });

  it('cobranças CONCORRENTES da mesma fatura: só UMA passa (lease CAS)', async () => {
    const invoice = makeInvoice({
      id: `in_concorrente_${runId}`,
      period_start: NOW_SECONDS + 3 * PERIOD,
      period_end: NOW_SECONDS + 4 * PERIOD,
    });
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.invoices.list.mockResolvedValue({ data: [invoice] });
    // A 1ª cobrança demora: a 2ª chega com o lease ainda de pé.
    stripeMock.invoices.pay.mockImplementation(
      () =>
        new Promise((resolve) => setTimeout(() => resolve({ ...invoice, status: 'paid' }), 200)),
    );

    const [first, second] = await Promise.all([
      payNowWithCard(tenantId, 'pm_1'),
      payNowWithCard(tenantId, 'pm_1'),
    ]);
    const results = [first, second];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.code === 'PAYMENT_IN_PROGRESS')).toHaveLength(1);
    // UMA cobrança só — nunca duas para a mesma competência.
    expect(stripeMock.invoices.pay).toHaveBeenCalledTimes(1);

    const mirror = await prisma.billingInvoice.findUniqueOrThrow({
      where: { stripeInvoiceId: invoice.id as string },
    });
    expect(mirror.status).toBe('PAID');
    expect(mirror.chargeLeaseUntil).toBeNull();
    expect(mirror.attemptCount).toBe(1); // só o vencedor conta
  });

  it('void e estorno blindam a fatura — pagamento manual recusado com mensagem real', async () => {
    // void: fatura anulada na Stripe (ex.: troca de plano com prorata).
    const voided = makeInvoice({
      id: `in_void_${runId}`,
      period_start: NOW_SECONDS + 4 * PERIOD,
      period_end: NOW_SECONDS + 5 * PERIOD,
    });
    await syncSubscriptionFromStripeEvent(
      makeEvent('invoice.voided', { ...voided, status: 'void' }),
    );
    stripeMock.paymentMethods.retrieve.mockResolvedValue(makeCard('pm_1'));
    stripeMock.invoices.list.mockResolvedValue({ data: [voided] });
    const voidedPay = await payNowWithCard(tenantId, 'pm_1');
    expect(voidedPay).toEqual({
      ok: false,
      code: 'NOTHING_TO_PAY',
      message: expect.any(String),
    });
    expect(stripeMock.invoices.pay).not.toHaveBeenCalled();

    // Estorno: paga → charge.refunded → REFUNDED (nunca volta a cobrar).
    const refunded = makeInvoice({
      id: `in_refund_${runId}`,
      period_start: NOW_SECONDS + 5 * PERIOD,
      period_end: NOW_SECONDS + 6 * PERIOD,
    });
    await syncSubscriptionFromStripeEvent(
      makeEvent('invoice.paid', {
        ...refunded,
        status: 'paid',
        status_transitions: { paid_at: NOW_SECONDS },
      }),
    );
    stripeMock.invoicePayments.list.mockResolvedValue({
      data: [{ id: 'ip_1', invoice: refunded.id, payment: { type: 'payment_intent' } }],
    });
    await syncSubscriptionFromStripeEvent(
      makeEvent('charge.refunded', {
        id: `ch_${runId}`,
        customer: CUSTOMER_ID,
        payment_intent: `pi_${runId}`,
      }),
    );
    let mirror = await prisma.billingInvoice.findUniqueOrThrow({
      where: { stripeInvoiceId: refunded.id as string },
    });
    expect(mirror.status).toBe('REFUNDED');
    expect(mirror.refundedAt).not.toBeNull();

    // O estorno NÃO re-cobra: pagar de novo é recusado.
    stripeMock.invoices.list.mockResolvedValue({ data: [refunded] });
    const refundedPay = await payNowWithCard(tenantId, 'pm_1');
    expect(refundedPay).toEqual({ ok: false, code: 'NOTHING_TO_PAY', message: expect.any(String) });
    expect(stripeMock.invoices.pay).not.toHaveBeenCalled();

    // E o payment_failed tardio da fatura estornada também é no-op.
    const late = await syncSubscriptionFromStripeEvent(
      makeEvent('invoice.payment_failed', refunded),
    );
    expect(late.handled).toBe(true);
    mirror = await prisma.billingInvoice.findUniqueOrThrow({
      where: { stripeInvoiceId: refunded.id as string },
    });
    expect(mirror.status).toBe('REFUNDED');
  });

  it('2ª assinatura VIVA na Stripe com banco atrasado → checkout bloqueado (nenhuma cobrança nova)', async () => {
    // Banco local acha que não há assinatura (webhook mudo), mas a Stripe
    // (autoridade) tem uma ATIVA — um 2º checkout cobraria mensalidade em
    // paralelo na MESMA competência.
    await prisma.subscription.update({
      where: { tenantId },
      data: { status: 'CANCELED', stripeSubscriptionId: `sub_viva_${runId}` },
    });
    stripeMock.subscriptions.retrieve.mockResolvedValue({
      id: `sub_viva_${runId}`,
      status: 'active',
    });

    await expect(
      createCheckoutSession({
        tenantId,
        userEmail: 'dup@exemplo.com',
        planId: starterId,
        planCode: 'STARTER',
      }),
    ).rejects.toThrow(PlanChangeError);
    expect(stripeMock.checkout.sessions.create).not.toHaveBeenCalled();
  });
});
