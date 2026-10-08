import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';

import {
  formatStripeAmount,
  getStripeFinancialOverview,
  listStripePayouts,
  listStripePayments,
  listStripeSubscriptions,
} from './financeiro-core';

/**
 * Módulo PURO (cliente Stripe injetado por parâmetro) → sem vi.mock nem
 * banco: os fakes são objetos simples com vi.fn() para espiar os
 * parâmetros enviados ao SDK.
 */
function fakeStripe(overrides: Record<string, unknown> = {}): Stripe {
  return {
    balance: { retrieve: vi.fn() },
    payouts: { list: vi.fn() },
    accounts: { retrieve: vi.fn() },
    subscriptions: { list: vi.fn() },
    products: { list: vi.fn() },
    charges: { list: vi.fn() },
    ...overrides,
  } as unknown as Stripe;
}

describe('formatStripeAmount', () => {
  it('formata em pt-BR na moeda informada', () => {
    expect(formatStripeAmount(9900, 'brl')).toMatch(/R\$\s?99,00/);
    expect(formatStripeAmount(1250, 'usd')).toMatch(/US\$\s?12,50/);
  });

  it('moeda inválida cai para BRL (fallback honesto)', () => {
    expect(formatStripeAmount(9900, 'XYZ')).toMatch(/R\$\s?99,00/);
  });

  it('centavos ausentes viram zero', () => {
    expect(formatStripeAmount(null, 'brl')).toMatch(/R\$\s?0,00/);
  });
});

describe('getStripeFinancialOverview', () => {
  it('soma disponível + pendente, mapeia moeda, schedule e último payout', async () => {
    const stripe = fakeStripe({
      balance: {
        retrieve: vi.fn().mockResolvedValue({
          available: [{ amount: 5000, currency: 'brl' }],
          pending: [{ amount: 1200, currency: 'brl' }],
        }),
      },
      payouts: {
        list: vi.fn().mockResolvedValue({
          data: [
            {
              id: 'po_1',
              amount: 3000,
              currency: 'brl',
              status: 'paid',
              arrival_date: 1_700_000_000,
            },
          ],
        }),
      },
      accounts: {
        retrieve: vi.fn().mockResolvedValue({
          default_currency: 'brl',
          settings: { payouts: { schedule: { interval: 'weekly' } } },
        }),
      },
    });

    const overview = await getStripeFinancialOverview(stripe);

    expect(overview.availableCents).toBe(5000);
    expect(overview.pendingCents).toBe(1200);
    expect(overview.totalCents).toBe(6200);
    expect(overview.currency).toBe('brl');
    expect(overview.nextPayoutLabel).toBe('Semanal');
    expect(overview.lastPayout).toMatchObject({
      id: 'po_1',
      amountCents: 3000,
      statusLabel: 'Pago',
    });
    expect(overview.lastPayout?.arrivalDate).toBeInstanceOf(Date);
    expect(stripe.payouts.list).toHaveBeenCalledWith({ limit: 1 });
  });

  it('sem schedule e sem payouts devolve "—" (null) sem quebrar', async () => {
    const stripe = fakeStripe({
      balance: {
        retrieve: vi
          .fn()
          .mockResolvedValue({ available: [], pending: [{ amount: 500, currency: 'brl' }] }),
      },
      payouts: { list: vi.fn().mockResolvedValue({ data: [] }) },
      accounts: { retrieve: vi.fn().mockResolvedValue({ default_currency: 'brl' }) },
    });

    const overview = await getStripeFinancialOverview(stripe);

    expect(overview.nextPayoutLabel).toBeNull();
    expect(overview.lastPayout).toBeNull();
    expect(overview.currency).toBe('brl');
  });

  it('propaga falha do SDK (a página captura e mostra o erro amigável)', async () => {
    const stripe = fakeStripe({
      balance: { retrieve: vi.fn().mockRejectedValue(new Error('boom')) },
      payouts: { list: vi.fn().mockResolvedValue({ data: [] }) },
      accounts: { retrieve: vi.fn().mockResolvedValue({}) },
    });
    await expect(getStripeFinancialOverview(stripe)).rejects.toThrow('boom');
  });
});

const SUB_FIXTURES = [
  {
    id: 'sub_1',
    status: 'active',
    created: 100,
    cancel_at_period_end: false,
    customer: { id: 'cus_1', name: 'Maria', email: 'maria@x.com' },
    items: {
      data: [
        {
          current_period_end: 200,
          price: {
            unit_amount: 9900,
            currency: 'brl',
            recurring: { interval: 'month' },
            metadata: { planCode: 'STARTER' },
            product: 'prod_1',
          },
        },
      ],
    },
  },
  {
    id: 'sub_2',
    status: 'trialing',
    created: 90,
    cancel_at_period_end: true,
    customer: 'cus_2', // não expandido (string)
    items: {
      data: [
        {
          current_period_end: 180,
          price: {
            unit_amount: 19900,
            currency: 'brl',
            recurring: { interval: 'month' },
            metadata: { planCode: 'PRO' },
            product: 'prod_2',
          },
        },
      ],
    },
  },
  {
    id: 'sub_3',
    status: 'canceled',
    created: 80,
    cancel_at_period_end: false,
    customer: { id: 'cus_3', name: 'João', email: 'joao@x.com' },
    items: {
      data: [
        {
          current_period_end: 160,
          price: {
            unit_amount: 29900,
            currency: 'brl',
            recurring: { interval: 'year' },
            metadata: { planCode: 'BUSINESS' },
            product: 'prod_3',
          },
        },
      ],
    },
  },
];

const PRODUCT_FIXTURES = [
  { id: 'prod_1', name: 'Starter' },
  { id: 'prod_2', name: 'Pro' },
  { id: 'prod_3', name: 'Business' },
];

function subscriptionsStripe(): Stripe {
  return fakeStripe({
    subscriptions: { list: vi.fn().mockResolvedValue({ data: SUB_FIXTURES }) },
    products: { list: vi.fn().mockResolvedValue({ data: PRODUCT_FIXTURES }) },
  });
}

describe('listStripeSubscriptions', () => {
  it('pede o expand correto e mapeia plano, produto, período e próxima cobrança', async () => {
    const stripe = subscriptionsStripe();
    const result = await listStripeSubscriptions(stripe, { page: 1, pageSize: 20 });

    expect(stripe.subscriptions.list).toHaveBeenCalledWith({
      limit: 100,
      expand: ['data.customer', 'data.items.data.price'],
    });
    expect(result.total).toBe(3);
    const first = result.rows[0]!;
    expect(first.planCode).toBe('STARTER');
    expect(first.productName).toBe('Starter');
    expect(first.intervalLabel).toBe('Mensal');
    expect(first.statusLabel).toBe('Ativa');
    expect(first.customerName).toBe('Maria');
    expect(first.nextChargeDate).toEqual(new Date(200 * 1000));
  });

  it('customer como string (não expandido) resolve o id sem quebrar', async () => {
    const stripe = subscriptionsStripe();
    const result = await listStripeSubscriptions(stripe, { page: 1, pageSize: 20 });
    const row = result.rows.find((r) => r.id === 'sub_2');
    expect(row?.customerId).toBe('cus_2');
    expect(row?.customerName).toBeNull();
    expect(row?.cancelAtPeriodEnd).toBe(true);
  });

  it('filtra em memória por status, plano, período e busca', async () => {
    const stripe = subscriptionsStripe();

    const byStatus = await listStripeSubscriptions(stripe, {
      page: 1,
      pageSize: 20,
      status: 'active',
    });
    expect(byStatus.rows.map((r) => r.id)).toEqual(['sub_1']);

    const byPlan = await listStripeSubscriptions(stripe, { page: 1, pageSize: 20, plan: 'PRO' });
    expect(byPlan.rows.map((r) => r.id)).toEqual(['sub_2']);

    const byPeriod = await listStripeSubscriptions(stripe, {
      page: 1,
      pageSize: 20,
      period: 'year',
    });
    expect(byPeriod.rows.map((r) => r.id)).toEqual(['sub_3']);

    const byQ = await listStripeSubscriptions(stripe, { page: 1, pageSize: 20, q: 'maria@x.com' });
    expect(byQ.rows.map((r) => r.id)).toEqual(['sub_1']);
  });

  it('pagina em memória e deriva as abas do conjunto INTEIRO (não do filtrado)', async () => {
    const stripe = subscriptionsStripe();

    const page2 = await listStripeSubscriptions(stripe, { page: 2, pageSize: 2, plan: 'BUSINESS' });
    expect(page2.total).toBe(1); // filtrado
    expect(page2.rows).toHaveLength(0); // única linha ficou na página 1

    const all = await listStripeSubscriptions(stripe, { page: 1, pageSize: 20, plan: 'BUSINESS' });
    expect(all.planCodes).toEqual(['STARTER', 'PRO', 'BUSINESS']);
    expect(all.periods).toEqual(['month', 'year']);
  });
});

const CHARGE_FIXTURES = [
  {
    id: 'ch_1',
    amount: 9900,
    currency: 'brl',
    status: 'succeeded',
    refunded: false,
    created: 300,
    customer: { id: 'cus_1', name: 'Maria', email: 'maria@x.com' },
    payment_method_details: { type: 'card' },
  },
  {
    id: 'ch_2',
    amount: 19900,
    currency: 'brl',
    status: 'succeeded',
    refunded: true,
    created: 200,
    customer: 'cus_2',
    payment_method_details: { type: 'pix' },
  },
  {
    id: 'ch_3',
    amount: 500,
    currency: 'brl',
    status: 'failed',
    refunded: false,
    created: 100,
    customer: null,
    payment_method_details: null,
  },
];

describe('listStripePayments', () => {
  const SUBSCRIPTION_BY_CUSTOMER = new Map([
    ['cus_1', 'sub_1'],
    ['cus_2', 'sub_2'],
  ]);

  it('mapeia método, enriquece a assinatura do banco local e marca estorno', async () => {
    const stripe = fakeStripe({
      charges: { list: vi.fn().mockResolvedValue({ data: CHARGE_FIXTURES }) },
    });
    const result = await listStripePayments(
      stripe,
      { page: 1, pageSize: 20 },
      SUBSCRIPTION_BY_CUSTOMER,
    );

    expect(stripe.charges.list).toHaveBeenCalledWith({ limit: 100, expand: ['data.customer'] });
    expect(result.total).toBe(3);

    const first = result.rows[0]!;
    expect(first.methodLabel).toBe('Cartão');
    expect(first.subscriptionId).toBe('sub_1');
    expect(first.statusLabel).toBe('Paga');
    expect(first.invoiceId).toBeNull(); // dahlia removeu charge.invoice — exibido como "—"

    const refunded = result.rows[1]!;
    expect(refunded.status).toBe('refunded');
    expect(refunded.statusLabel).toBe('Estornada');
    expect(refunded.subscriptionId).toBe('sub_2');

    const failed = result.rows[2]!;
    expect(failed.customerId).toBeNull();
    expect(failed.subscriptionId).toBeNull();
    expect(failed.statusLabel).toBe('Falhou');
  });

  it('filtra por status (incluindo refunded) e busca', async () => {
    const stripe = fakeStripe({
      charges: { list: vi.fn().mockResolvedValue({ data: CHARGE_FIXTURES }) },
    });

    const refunded = await listStripePayments(
      stripe,
      { page: 1, pageSize: 20, status: 'refunded' },
      SUBSCRIPTION_BY_CUSTOMER,
    );
    expect(refunded.rows.map((r) => r.id)).toEqual(['ch_2']);

    const byQ = await listStripePayments(
      stripe,
      { page: 1, pageSize: 20, q: 'maria' },
      SUBSCRIPTION_BY_CUSTOMER,
    );
    expect(byQ.rows.map((r) => r.id)).toEqual(['ch_1']);
  });
});

const PAYOUT_FIXTURES = [
  {
    id: 'po_1',
    amount: 1000,
    currency: 'brl',
    status: 'pending',
    created: 100,
    arrival_date: 500,
    method: 'standard',
    type: 'bank_account',
  },
  {
    id: 'po_2',
    amount: 2000,
    currency: 'brl',
    status: 'in_transit',
    created: 90,
    arrival_date: 400,
    method: 'standard',
    type: 'bank_account',
  },
  {
    id: 'po_3',
    amount: 3000,
    currency: 'brl',
    status: 'paid',
    created: 80,
    arrival_date: 300,
    method: 'standard',
    type: 'bank_account',
  },
  {
    id: 'po_4',
    amount: 4000,
    currency: 'brl',
    status: 'failed',
    created: 70,
    arrival_date: 200,
    method: 'instant',
    type: 'card',
  },
  {
    id: 'po_5',
    amount: 5000,
    currency: 'brl',
    status: 'canceled',
    created: 60,
    arrival_date: 100,
    method: 'standard',
    type: 'bank_account',
  },
];

describe('listStripePayouts', () => {
  it('aplica o mapeamento amigável EXATO da spec §4', async () => {
    const stripe = fakeStripe({
      payouts: { list: vi.fn().mockResolvedValue({ data: PAYOUT_FIXTURES }) },
    });
    const result = await listStripePayouts(stripe, { page: 1, pageSize: 20 });

    expect(result.rows.map((r) => [r.status, r.statusLabel, r.statusVariant])).toEqual([
      ['pending', 'Pendente', 'outline'],
      ['in_transit', 'Em trânsito', 'secondary'],
      ['paid', 'Pago', 'default'],
      ['failed', 'Falhou', 'destructive'],
      ['canceled', 'Cancelado', 'outline'],
    ]);
    expect(result.rows[0]!.arrivalDate).toEqual(new Date(500 * 1000));
  });

  it('filtra por status, busca por id e pagina em memória', async () => {
    const stripe = fakeStripe({
      payouts: { list: vi.fn().mockResolvedValue({ data: PAYOUT_FIXTURES }) },
    });

    const paid = await listStripePayouts(stripe, { page: 1, pageSize: 20, status: 'paid' });
    expect(paid.total).toBe(1);
    expect(paid.rows[0]!.id).toBe('po_3');

    const byQ = await listStripePayouts(stripe, { page: 1, pageSize: 20, q: 'po_4' });
    expect(byQ.rows.map((r) => r.id)).toEqual(['po_4']);

    const page2 = await listStripePayouts(stripe, { page: 2, pageSize: 3 });
    expect(page2.total).toBe(5);
    expect(page2.rows.map((r) => r.id)).toEqual(['po_4', 'po_5']);
  });
});
