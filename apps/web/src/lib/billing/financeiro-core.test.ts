/**
 * Visão geral financeira — regra PURA sobre o espelho sincronizado:
 * fatura PAID confirmada conta como quitada; REFUNDED aparece separada e
 * nunca conta; OPEN com vencimento no passado é vencida; a próxima
 * cobrança é a fatura aberta mais antiga OU o próximo ciclo do plano.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { BillingInvoiceStatus } from '@smartatende/database';
import { buildTenantFinancialOverview, type TenantInvoiceRow } from './financeiro-core';

const { OPEN, PAID, REFUNDED, VOID } = BillingInvoiceStatus;

function row(partial: Partial<TenantInvoiceRow> & { id: string }): TenantInvoiceRow {
  return {
    stripeInvoiceId: `in_${partial.id}`,
    periodStart: null,
    periodEnd: null,
    issuedAt: null,
    amountDueCents: 4900,
    currency: 'brl',
    status: PAID,
    dueDate: null,
    paidAt: null,
    refundedAt: null,
    attemptCount: 0,
    hostedInvoiceUrl: null,
    invoicePdfUrl: null,
    ...partial,
  };
}

const subscription = {
  status: 'ACTIVE' as const,
  planName: 'Starter',
  planPriceCents: 4900,
  currentPeriodStart: new Date('2026-11-01T00:00:00Z'),
  currentPeriodEnd: new Date('2026-12-01T00:00:00Z'),
  trialEndsAt: null,
  cancelAtPeriodEnd: false,
};

describe('buildTenantFinancialOverview', () => {
  it('sem faturas: próximo débito é o próximo ciclo do plano', () => {
    const overview = buildTenantFinancialOverview(subscription, []);
    expect(overview.lastPaid).toBeNull();
    expect(overview.open).toEqual([]);
    expect(overview.overdue).toEqual([]);
    expect(overview.history).toEqual([]);
    expect(overview.nextCharge).toEqual({
      amountCents: 4900,
      date: subscription.currentPeriodEnd,
      source: 'cycle',
    });
  });

  it('fatura aberta VENCIDA vira a próxima cobrança e aparece em overdue', () => {
    const past = new Date('2026-10-25T00:00:00Z');
    const overview = buildTenantFinancialOverview(
      subscription,
      [row({ id: '1', status: OPEN, amountDueCents: 4900, dueDate: past })],
      new Date('2026-11-03T00:00:00Z'),
    );
    expect(overview.open).toHaveLength(1);
    expect(overview.overdue).toHaveLength(1);
    expect(overview.nextCharge).toEqual({ amountCents: 4900, date: past, source: 'invoice' });
  });

  it('fatura aberta com vencimento no FUTURO não é vencida', () => {
    const future = new Date('2026-11-20T00:00:00Z');
    const overview = buildTenantFinancialOverview(
      subscription,
      [row({ id: '1', status: OPEN, dueDate: future })],
      new Date('2026-11-03T00:00:00Z'),
    );
    expect(overview.open).toHaveLength(1);
    expect(overview.overdue).toEqual([]);
  });

  it('última fatura paga: valor, data de confirmação e competência', () => {
    const overview = buildTenantFinancialOverview(subscription, [
      row({ id: 'old', status: PAID, paidAt: new Date('2026-10-01T00:00:00Z') }),
      row({
        id: 'new',
        status: PAID,
        paidAt: new Date('2026-11-01T00:00:00Z'),
        amountDueCents: 5900,
      }),
    ]);
    expect(overview.lastPaid?.id).toBe('new');
    expect(overview.lastPaid?.amountDueCents).toBe(5900);
    expect(overview.history).toHaveLength(2);
  });

  it('estornada NÃO conta como quitada e aparece no histórico + refunded', () => {
    const overview = buildTenantFinancialOverview(subscription, [
      row({ id: '1', status: REFUNDED, refundedAt: new Date('2026-11-02T00:00:00Z') }),
      row({ id: '2', status: VOID }),
    ]);
    expect(overview.lastPaid).toBeNull();
    expect(overview.history).toHaveLength(1);
    expect(overview.refunded).toHaveLength(1);
    // Nenhuma aberta: próxima cobrança volta a ser o ciclo.
    expect(overview.nextCharge?.source).toBe('cycle');
  });

  it('assinatura CANCELADA não projeta próxima cobrança de ciclo', () => {
    const overview = buildTenantFinancialOverview({ ...subscription, status: 'CANCELED' }, [
      row({ id: '1', status: PAID, paidAt: new Date('2026-10-01T00:00:00Z') }),
    ]);
    expect(overview.nextCharge).toBeNull();
  });
});
