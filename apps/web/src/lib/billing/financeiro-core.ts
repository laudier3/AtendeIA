import 'server-only';

import type Stripe from 'stripe';
import { prisma, BillingInvoiceStatus } from '@smartatende/database';

import {
  listTenantInvoiceRows,
  snapshotFromStripeInvoice,
  syncInvoiceRecordsBatch,
  type StripeInvoiceSnapshot,
} from '@/lib/billing/invoice-core';

/**
 * Área Financeiro do tenant (substitui a antiga aba "Cartões"): visão
 * geral, faturas e histórico reais. Regras:
 * - Dados SEMPRE do backend, escopados pelo tenantId da sessão validada —
 *   nenhum id/customer vem do client (o customer vem do banco).
 * - A leitura faz AUTO-CURA do espelho: sincroniza as faturas listadas na
 *   Stripe com as MESMAS regras monotônicas do webhook — divergência entre
 *   Stripe e banco se corrige com evidência confiável (a resposta da
 *   própria Stripe), nunca com palpite.
 * - URLs oficiais (ver/baixar fatura) só existem quando a Stripe as
 *   entrega; nada de link inventado.
 */

export type TenantInvoiceRow = {
  id: string;
  stripeInvoiceId: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  /** Emissão da fatura na Stripe (invoice.created). */
  issuedAt: Date | null;
  amountDueCents: number;
  currency: string;
  status: BillingInvoiceStatus;
  dueDate: Date | null;
  paidAt: Date | null;
  refundedAt: Date | null;
  /** Tentativas de cobrança iniciadas desta fatura (distingue fatura
   * paga de fatura com tentativas falhas — nunca re-cobrada em dobro). */
  attemptCount: number;
  /** Link oficial da fatura (Stripe) — null quando indisponível. */
  hostedInvoiceUrl: string | null;
  /** PDF oficial da fatura (Stripe) — null quando indisponível. */
  invoicePdfUrl: string | null;
};

export type TenantFinancialOverview = {
  status: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING';
  planName: string;
  planPriceCents: number;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  /** Última fatura quitada (valor, confirmação e competência). */
  lastPaid: TenantInvoiceRow | null;
  /** Próximo débito: fatura aberta mais antiga OU próximo ciclo. */
  nextCharge: { amountCents: number; date: Date | null; source: 'invoice' | 'cycle' } | null;
  /** Faturas em aberto (ordenadas por competência). */
  open: TenantInvoiceRow[];
  /** Abertas e VENCIDAS (dueDate no passado). */
  overdue: TenantInvoiceRow[];
  /** Histórico: quitadas + estornadas, mais recentes primeiro. */
  history: TenantInvoiceRow[];
  /** Estornadas/contestadas (situação real — nunca re-cobradas em silêncio). */
  refunded: TenantInvoiceRow[];
};

export type FinanceiroSubscriptionInput = {
  status: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING';
  planName: string;
  planPriceCents: number;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
};

/**
 * Visão geral financeira — REGRA PURA (sem banco/Stripe), sobre o espelho
 * já sincronizado. "Paga" é status PAID confirmado; REFUNDED aparece
 * separado e nunca conta como quitada; OPEN com vencimento no passado é
 * vencida.
 */
export function buildTenantFinancialOverview(
  subscription: FinanceiroSubscriptionInput,
  invoices: readonly TenantInvoiceRow[],
  now: Date = new Date(),
): TenantFinancialOverview {
  const open = invoices.filter((row) => row.status === BillingInvoiceStatus.OPEN).sort(byPeriodAsc);
  const overdue = open.filter(
    (row) => row.dueDate !== null && row.dueDate.getTime() < now.getTime(),
  );
  const paid = invoices.filter((row) => row.status === BillingInvoiceStatus.PAID);
  const refunded = invoices.filter((row) => row.status === BillingInvoiceStatus.REFUNDED);
  const history = [...paid, ...refunded].sort(bySettledDesc);

  const lastPaid = paid.sort(bySettledDesc)[0] ?? null;

  const openByPeriod = open[0];
  const cycleNext =
    subscription.status === 'CANCELED'
      ? null
      : {
          amountCents: subscription.planPriceCents,
          date: subscription.currentPeriodEnd,
          source: 'cycle' as const,
        };
  const nextCharge = openByPeriod
    ? {
        amountCents: openByPeriod.amountDueCents,
        date: openByPeriod.dueDate ?? openByPeriod.periodEnd,
        source: 'invoice' as const,
      }
    : cycleNext;

  return {
    status: subscription.status,
    planName: subscription.planName,
    planPriceCents: subscription.planPriceCents,
    currentPeriodStart: subscription.currentPeriodStart,
    currentPeriodEnd: subscription.currentPeriodEnd,
    trialEndsAt: subscription.trialEndsAt,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    lastPaid,
    nextCharge,
    open,
    overdue,
    history,
    refunded,
  };
}

function byPeriodAsc(a: TenantInvoiceRow, b: TenantInvoiceRow): number {
  const at = a.periodStart?.getTime() ?? 0;
  const bt = b.periodStart?.getTime() ?? 0;
  return at - bt;
}

function bySettledDesc(a: TenantInvoiceRow, b: TenantInvoiceRow): number {
  const at = (a.paidAt ?? a.refundedAt)?.getTime() ?? 0;
  const bt = (b.paidAt ?? b.refundedAt)?.getTime() ?? 0;
  return bt - at;
}

export type LoadTenantFinanceiroResult = {
  overview: TenantFinancialOverview;
  invoices: TenantInvoiceRow[];
  /** Faturas sincronizadas nesta leitura (auto-cura do espelho). */
  synced: { applied: number; skipped: number };
};

/**
 * Carrega (e auto-cura) as faturas do tenant direto da Stripe: lista as
 * mais recentes do customer, aplica ao espelho com as regras monotônicas
 * e devolve o histórico + overview. Nunca inventa cobrança — leitura pura.
 */
export async function loadTenantFinanceiro(
  tenantId: string,
  customerId: string,
  stripe: Stripe,
): Promise<LoadTenantFinanceiroResult> {
  const [stripeInvoices, subscription] = await Promise.all([
    stripe.invoices.list({ customer: customerId, limit: 100 }),
    prisma.subscription.findUnique({
      where: { tenantId },
      select: {
        status: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        trialEndsAt: true,
        cancelAtPeriodEnd: true,
        plan: { select: { name: true, priceCents: true } },
      },
    }),
  ]);

  const snapshots = stripeInvoices.data
    .map(snapshotFromStripeInvoice)
    .filter((snapshot): snapshot is StripeInvoiceSnapshot => snapshot !== null);
  const synced = await syncInvoiceRecordsBatch(tenantId, snapshots);

  const rows = await listTenantInvoiceRows(tenantId);
  const urlsById = new Map<string, { hosted: string | null; pdf: string | null }>(
    stripeInvoices.data.map((invoice) => [
      invoice.id,
      { hosted: invoice.hosted_invoice_url ?? null, pdf: invoice.invoice_pdf ?? null },
    ]),
  );

  const invoices: TenantInvoiceRow[] = rows.map((row) => {
    const urls = urlsById.get(row.stripeInvoiceId);
    return {
      id: row.id,
      stripeInvoiceId: row.stripeInvoiceId,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      issuedAt: row.issuedAt,
      amountDueCents: row.amountDueCents,
      currency: row.currency,
      status: row.status,
      dueDate: row.dueDate,
      paidAt: row.paidAt,
      refundedAt: row.refundedAt,
      attemptCount: row.attemptCount,
      hostedInvoiceUrl: urls?.hosted ?? null,
      invoicePdfUrl: urls?.pdf ?? null,
    };
  });

  if (!subscription) {
    throw new Error(`Sem linha de assinatura para o tenant ${tenantId}.`);
  }

  return {
    overview: buildTenantFinancialOverview(
      {
        status: subscription.status,
        planName: subscription.plan.name,
        planPriceCents: subscription.plan.priceCents,
        currentPeriodStart: subscription.currentPeriodStart,
        currentPeriodEnd: subscription.currentPeriodEnd,
        trialEndsAt: subscription.trialEndsAt,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      },
      invoices,
    ),
    invoices,
    synced,
  };
}
