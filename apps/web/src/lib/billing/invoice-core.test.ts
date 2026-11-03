/**
 * Regras PURAS do núcleo anti cobrança duplicada (sem banco/Stripe): a
 * máquina de transições monotônicas decide sozinha — um payment_failed
 * tardio NUNCA regride uma fatura quitada; estorno só transforma PAID; e
 * o snapshot da fatura normaliza o payload da Stripe (API dahlia) para o
 * espelho. As escritas com banco (syncInvoiceRecord/lease) são cobertas
 * pelo projeto `integration` (billing-duplicate-charge).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { BillingInvoiceStatus } from '@smartatende/database';
import { decideInvoiceTransition, snapshotFromStripeInvoice } from './invoice-core';

describe('decideInvoiceTransition (máquina monotônica)', () => {
  const { DRAFT, OPEN, PAID, VOID, UNCOLLECTIBLE, REFUNDED } = BillingInvoiceStatus;

  it('novo registro: aceita o estado vindo da Stripe', () => {
    expect(decideInvoiceTransition(null, OPEN)).toBe(OPEN);
    expect(decideInvoiceTransition(null, PAID)).toBe(PAID);
    expect(decideInvoiceTransition(null, VOID)).toBe(VOID);
    expect(decideInvoiceTransition(null, UNCOLLECTIBLE)).toBe(UNCOLLECTIBLE);
    expect(decideInvoiceTransition(null, DRAFT)).toBe(DRAFT);
  });

  it('estado igual → no-op (idempotente por valor)', () => {
    expect(decideInvoiceTransition(OPEN, OPEN)).toBeNull();
    expect(decideInvoiceTransition(PAID, PAID)).toBeNull();
    expect(decideInvoiceTransition(VOID, VOID)).toBeNull();
  });

  it('OPEN/UNCOLLECTIBLE → PAID é a única chegada à quitação', () => {
    expect(decideInvoiceTransition(OPEN, PAID)).toBe(PAID);
    expect(decideInvoiceTransition(UNCOLLECTIBLE, PAID)).toBe(PAID);
    expect(decideInvoiceTransition(DRAFT, PAID)).toBe(PAID);
  });

  it('PAID é terminal: payment_failed/void/uncollectible tardios NÃO regridem', () => {
    expect(decideInvoiceTransition(PAID, OPEN)).toBeNull();
    expect(decideInvoiceTransition(PAID, UNCOLLECTIBLE)).toBeNull();
    expect(decideInvoiceTransition(PAID, VOID)).toBeNull();
    expect(decideInvoiceTransition(PAID, DRAFT)).toBeNull();
    // E nada reabre depois de um estorno.
    expect(decideInvoiceTransition(REFUNDED, OPEN)).toBeNull();
    expect(decideInvoiceTransition(REFUNDED, PAID)).toBeNull();
  });

  it('estorno só transforma fatura QUITADA (nunca reabre uma aberta)', () => {
    expect(decideInvoiceTransition(PAID, null, true)).toBe(REFUNDED);
    expect(decideInvoiceTransition(OPEN, null, true)).toBeNull();
    expect(decideInvoiceTransition(null, null, true)).toBeNull();
    expect(decideInvoiceTransition(VOID, null, true)).toBeNull();
  });

  it('transições comuns entre estados não quitados', () => {
    expect(decideInvoiceTransition(OPEN, UNCOLLECTIBLE)).toBe(UNCOLLECTIBLE);
    expect(decideInvoiceTransition(UNCOLLECTIBLE, OPEN)).toBe(OPEN);
    expect(decideInvoiceTransition(OPEN, VOID)).toBe(VOID);
    expect(decideInvoiceTransition(DRAFT, OPEN)).toBe(OPEN);
  });

  it('incoming desconhecido é no-op', () => {
    expect(decideInvoiceTransition(null, null)).toBeNull();
    expect(decideInvoiceTransition(OPEN, null)).toBeNull();
  });
});

describe('snapshotFromStripeInvoice (normalização API dahlia → espelho)', () => {
  const base = {
    id: 'in_1',
    status: 'open' as const,
    created: 1_700_000_000,
    period_start: 1_700_000_000,
    period_end: 1_700_000_000 + 30 * 86_400,
    amount_due: 4900,
    currency: 'brl',
    due_date: 1_700_000_000 + 7 * 86_400,
    status_transitions: { paid_at: null },
  };

  it('mapeia os campos da fatura (competência, emissão, valor, vencimento)', () => {
    const snapshot = snapshotFromStripeInvoice(base);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.stripeInvoiceId).toBe('in_1');
    expect(snapshot?.periodStart).toBe(1_700_000_000);
    expect(snapshot?.periodEnd).toBe(1_700_000_000 + 30 * 86_400);
    expect(snapshot?.issuedAt).toBe(1_700_000_000);
    expect(snapshot?.amountDueCents).toBe(4900);
    expect(snapshot?.currency).toBe('brl');
    expect(snapshot?.dueDate).toBe(1_700_000_000 + 7 * 86_400);
    expect(snapshot?.status).toBe('open');
  });

  it('extrai a subscription do parent.subscription_details (API dahlia não tem invoice.subscription)', () => {
    const snapshot = snapshotFromStripeInvoice({
      ...base,
      parent: { subscription_details: { subscription: 'sub_1' } },
    });
    expect(snapshot?.stripeSubscriptionId).toBe('sub_1');
    expect(snapshotFromStripeInvoice(base)?.stripeSubscriptionId).toBeNull();
  });

  it('draft e fatura sem id não são espelháveis → null', () => {
    expect(snapshotFromStripeInvoice({ ...base, status: 'draft' })).toBeNull();
    expect(snapshotFromStripeInvoice({ ...base, id: '' })).toBeNull();
    expect(snapshotFromStripeInvoice(null)).toBeNull();
  });

  it('payload mínimo (fixture de teste/API parcial) vira snapshot seguro', () => {
    const snapshot = snapshotFromStripeInvoice({ id: 'in_min', status: null });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.stripeInvoiceId).toBe('in_min');
    expect(snapshot?.amountDueCents).toBe(0);
    expect(snapshot?.currency).toBeNull();
    expect(snapshot?.periodStart).toBeNull();
    expect(snapshot?.status).toBe('unknown');
  });
});
