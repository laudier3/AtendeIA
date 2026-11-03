/**
 * Leitura da área Financeiro (loadTenantFinanceiro) com banco REAL e
 * Stripe mockada no SDK: a auto-cura da leitura aplica as MESMAS regras
 * monotônicas do webhook (Stripe dizendo "open" NUNCA reabre fatura
 * quitada no espelho), o histórico devolvido carrega os links OFICIAIS
 * (ver/baixar) vindos da Stripe e o overview nasce do espelho — incluindo
 * a distinção quitada × aberta.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const stripeMock = vi.hoisted(() => ({
  invoices: { list: vi.fn() },
}));

import { prisma } from '@smartatende/database';
import { BillingInvoiceStatus } from '@smartatende/database';
import { loadTenantFinanceiro } from '@/lib/billing/financeiro-core';

const runId = randomUUID().slice(0, 8);
const CUSTOMER_ID = `cus_fin_${runId}`;
const NOW = Math.floor(Date.now() / 1000);
const PERIOD = 30 * 86_400;

let tenantId = '';
let starterId = '';

function invoice(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    id: `in_fin_${runId}`,
    object: 'invoice',
    status: 'open',
    customer: CUSTOMER_ID,
    created: NOW - PERIOD,
    period_start: NOW - PERIOD,
    period_end: NOW,
    amount_due: 4900,
    currency: 'brl',
    status_transitions: { paid_at: null },
    ...partial,
  };
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterId = starter.id;
  const tenant = await prisma.tenant.create({
    data: { slug: `fin-${runId}`, name: 'Fin Tenant', planId: starterId },
  });
  tenantId = tenant.id;
  await prisma.subscription.create({
    data: {
      tenantId,
      planId: starterId,
      status: 'ACTIVE',
      stripeCustomerId: CUSTOMER_ID,
      currentPeriodStart: new Date((NOW - PERIOD) * 1000),
      currentPeriodEnd: new Date((NOW + PERIOD) * 1000),
    },
  });
});

afterAll(async () => {
  await prisma.subscription.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
});

beforeEach(() => {
  stripeMock.invoices.list.mockReset();
});

describe('loadTenantFinanceiro (auto-cura + links oficiais + overview)', () => {
  it('espelha as faturas da Stripe, funde os links oficiais e monta o overview', async () => {
    const paid = invoice({
      id: `in_pago_${runId}`,
      status: 'paid',
      status_transitions: { paid_at: NOW - PERIOD + 60 },
      hosted_invoice_url: `https://dashboard.stripe.com/test/invoices/in_pago_${runId}`,
      invoice_pdf: `https://pay.stripe.com/invoice/in_pago_${runId}/pdf`,
    });
    const open = invoice({
      id: `in_aberta_${runId}`,
      period_start: NOW,
      period_end: NOW + PERIOD,
      due_date: NOW + 7 * 86_400,
    });
    stripeMock.invoices.list.mockResolvedValue({ data: [paid, open] });

    const financeiro = await loadTenantFinanceiro(tenantId, CUSTOMER_ID, stripeMock as never);

    // Auto-cura aplicou as duas (linhas novas no espelho).
    expect(financeiro.synced).toEqual({ applied: 2, skipped: 0 });

    // Links OFICIAIS da Stripe fundidos no histórico.
    const paidRow = financeiro.invoices.find((r) => r.stripeInvoiceId === paid.id);
    expect(paidRow?.status).toBe(BillingInvoiceStatus.PAID);
    expect(paidRow?.hostedInvoiceUrl).toBe(paid.hosted_invoice_url);
    expect(paidRow?.invoicePdfUrl).toBe(paid.invoice_pdf);
    expect(paidRow?.paidAt).toEqual(new Date((NOW - PERIOD + 60) * 1000));

    const openRow = financeiro.invoices.find((r) => r.stripeInvoiceId === open.id);
    expect(openRow?.status).toBe(BillingInvoiceStatus.OPEN);
    expect(openRow?.hostedInvoiceUrl).toBeNull();
    expect(openRow?.attemptCount).toBe(0);

    // Overview: última paga = fatura quitada; próxima cobrança = a aberta.
    expect(financeiro.overview.lastPaid?.stripeInvoiceId).toBe(paid.id);
    expect(financeiro.overview.lastPaid?.amountDueCents).toBe(4900);
    expect(financeiro.overview.open).toHaveLength(1);
    expect(financeiro.overview.nextCharge?.source).toBe('invoice');
    expect(financeiro.overview.nextCharge?.amountCents).toBe(4900);

    // Persistiu no banco (o webhook depois também vai ver as linhas).
    const rows = await prisma.billingInvoice.findMany({ where: { tenantId } });
    expect(rows).toHaveLength(2);
  });

  it('Stripe dizendo "open" NUNCA reabre fatura quitada no espelho (monotônica)', async () => {
    // O espelho já sabe: a fatura foi PAGA (webhook chegou antes). A
    // leitura de auto-cura vê a Stripe "atrasada" (ainda open) — o estado
    // quitado é preservado. Competência PRÓPRIA (espelho é único por
    // tenant+competência — o teste anterior usou o período atual).
    const paid = invoice({
      id: `in_quitada_${runId}`,
      status: 'paid',
      created: NOW - 2 * PERIOD,
      period_start: NOW - 2 * PERIOD,
      period_end: NOW - PERIOD,
      status_transitions: { paid_at: NOW - 2 * PERIOD + 60 },
    });
    await prisma.billingInvoice.create({
      data: {
        tenantId,
        stripeInvoiceId: paid.id as string,
        periodStart: new Date((NOW - 2 * PERIOD) * 1000),
        periodEnd: new Date((NOW - PERIOD) * 1000),
        amountDueCents: 4900,
        status: BillingInvoiceStatus.PAID,
        paidAt: new Date((NOW - 2 * PERIOD + 60) * 1000),
      },
    });
    stripeMock.invoices.list.mockResolvedValue({
      data: [{ ...paid, status: 'open', status_transitions: { paid_at: null } }],
    });

    const financeiro = await loadTenantFinanceiro(tenantId, CUSTOMER_ID, stripeMock as never);
    expect(financeiro.synced).toEqual({ applied: 0, skipped: 1 });

    const row = financeiro.invoices.find((r) => r.stripeInvoiceId === paid.id);
    expect(row?.status).toBe(BillingInvoiceStatus.PAID);
    expect(row?.paidAt).not.toBeNull();
    // A quitada está no histórico como PAGA; lastPaid fica com a mais
    // recente (a do teste anterior — mesma ordem do mundo real).
    expect(financeiro.overview.lastPaid).not.toBeNull();
    expect(financeiro.overview.history.map((r) => r.stripeInvoiceId)).toContain(paid.id);
  });
});
