/**
 * Isolamento do espelho financeiro (anti vazamento entre tenants): o
 * histórico de faturas de um tenant JAMAIS vaza para outro — as consultas
 * do núcleo são todas escopadas por tenantId no BACKEND (spec: cada
 * usuário vê só os próprios dados; nunca confiar no frontend). Prova com
 * a mesma competência nos DOIS tenants que a resposta muda por tenant, e
 * que a área Financeiro (loadTenantFinanceiro) monta o overview só com as
 * linhas do próprio tenant.
 *
 * Banco REAL (projeto `security` do Vitest, globalSetup exige Postgres).
 * Mocks mínimos: `server-only` (não-React) e um stub do SDK da Stripe
 * (leitura de faturas vazia — nada de rede).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { prisma } from '@smartatende/database';
import { BillingInvoiceStatus } from '@smartatende/database';
import { isTenantPeriodSettled, listTenantInvoiceRows } from '@/lib/billing/invoice-core';
import { loadTenantFinanceiro } from '@/lib/billing/financeiro-core';

const runId = randomUUID().slice(0, 8);
const PERIOD = 30 * 86_400;
// A MESMA competência nos dois tenants — o que muda é o dono da linha.
const SHARED_PERIOD_START = new Date(1_760_000_000_000);

let tenantAId = '';
let tenantBId = '';
let starterId = '';

const fakeStripe = {
  invoices: { list: vi.fn(async () => ({ data: [] as unknown[] })) },
} as unknown as Parameters<typeof loadTenantFinanceiro>[2];

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterId = starter.id;

  const [a, b] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `fin-sec-a-${runId}`, name: 'Sec A', planId: starterId },
    }),
    prisma.tenant.create({
      data: { slug: `fin-sec-b-${runId}`, name: 'Sec B', planId: starterId },
    }),
  ]);
  tenantAId = a.id;
  tenantBId = b.id;

  // Assinaturas (a área Financeiro exige a linha para montar o overview).
  await prisma.subscription.createMany({
    data: [
      { tenantId: tenantAId, planId: starterId, status: 'ACTIVE' },
      { tenantId: tenantBId, planId: starterId, status: 'ACTIVE' },
    ],
  });

  // A: competência X QUITADA. B: MESMA competência X ainda ABERTA (o teste
  // de "settled" só é honesto se a data for idêntica nos dois lados).
  await prisma.billingInvoice.createMany({
    data: [
      {
        tenantId: tenantAId,
        stripeInvoiceId: `in_sec_a_${runId}`,
        periodStart: SHARED_PERIOD_START,
        periodEnd: new Date(SHARED_PERIOD_START.getTime() + PERIOD * 1000),
        amountDueCents: 4900,
        status: BillingInvoiceStatus.PAID,
        paidAt: new Date(),
      },
      {
        tenantId: tenantBId,
        stripeInvoiceId: `in_sec_b_${runId}`,
        periodStart: SHARED_PERIOD_START,
        periodEnd: new Date(SHARED_PERIOD_START.getTime() + PERIOD * 1000),
        amountDueCents: 4900,
        status: BillingInvoiceStatus.OPEN,
      },
    ],
  });
});

afterAll(async () => {
  await prisma.billingInvoice.deleteMany({
    where: { tenantId: { in: [tenantAId, tenantBId] } },
  });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
});

describe('espelho financeiro: isolamento entre tenants', () => {
  it('listTenantInvoiceRows: A nunca enxerga as faturas de B (e vice-versa)', async () => {
    const rowsA = await listTenantInvoiceRows(tenantAId);
    expect(rowsA).toHaveLength(1);
    expect(rowsA[0]?.stripeInvoiceId).toBe(`in_sec_a_${runId}`);
    expect(rowsA[0]?.status).toBe(BillingInvoiceStatus.PAID);

    const rowsB = await listTenantInvoiceRows(tenantBId);
    expect(rowsB).toHaveLength(1);
    expect(rowsB[0]?.stripeInvoiceId).toBe(`in_sec_b_${runId}`);
    expect(rowsB[0]?.status).toBe(BillingInvoiceStatus.OPEN);
  });

  it('isTenantPeriodSettled: mesma competência, resposta por DONO da linha', async () => {
    // A quitou a competência X; B ainda não — a mesma data responde por
    // tenant, nunca pelo banco inteiro.
    expect(await isTenantPeriodSettled(tenantAId, SHARED_PERIOD_START)).toBe(true);
    expect(await isTenantPeriodSettled(tenantBId, SHARED_PERIOD_START)).toBe(false);

    // A não herda quitação de competência que só B tem (data estranha).
    expect(await isTenantPeriodSettled(tenantAId, new Date(1_700_000_000_000))).toBe(false);
    // Data nula nunca conta como quitada (nenhuma linha é varrida).
    expect(await isTenantPeriodSettled(tenantAId, null)).toBe(false);
  });

  it('área Financeiro: overview montado SÓ com as linhas do próprio tenant', async () => {
    const financeiro = await loadTenantFinanceiro(tenantAId, `cus_a_${runId}`, fakeStripe);

    // Histórico: 1 linha, e é a de A — a fatura OPEN de B não aparece.
    expect(financeiro.invoices).toHaveLength(1);
    expect(financeiro.invoices[0]?.stripeInvoiceId).toBe(`in_sec_a_${runId}`);

    // Overview: última paga = fatura de A (R$ 49,00) — se B vazasse, o
    // valor/status viriam da linha de B (OPEN, sem pagamento).
    expect(financeiro.overview.lastPaid?.stripeInvoiceId).toBe(`in_sec_a_${runId}`);
    expect(financeiro.overview.lastPaid?.amountDueCents).toBe(4900);
    expect(financeiro.overview.open).toHaveLength(0);
    expect(financeiro.overview.overdue).toHaveLength(0);
  });

  it('auto-cura da leitura NÃO vaza: fatura devolvida pela Stripe do customer B não entra no espelho de A', async () => {
    // O stub devolve uma fatura "do customer" — mas o sync usa o tenantId
    // passado (A). B continua intocado, e a fatura entra na linha de A.
    const fakeStripeWithInvoice = {
      invoices: {
        list: vi.fn(async () => ({
          data: [
            {
              id: `in_cura_${runId}`,
              status: 'open',
              period_start: 1_760_200_000,
              period_end: 1_760_200_000 + PERIOD,
              amount_due: 5900,
              currency: 'brl',
            },
          ],
        })),
      },
    } as unknown as Parameters<typeof loadTenantFinanceiro>[2];

    const financeiro = await loadTenantFinanceiro(
      tenantAId,
      `cus_a_${runId}`,
      fakeStripeWithInvoice,
    );
    expect(financeiro.synced.applied).toBe(1);
    expect(financeiro.invoices).toHaveLength(2); // A agora tem 2 linhas

    // B continua com UMA linha só (a própria) — a fatura do stub era de A.
    const rowsB = await listTenantInvoiceRows(tenantBId);
    expect(rowsB).toHaveLength(1);
    expect(rowsB[0]?.stripeInvoiceId).toBe(`in_sec_b_${runId}`);
  });
});
