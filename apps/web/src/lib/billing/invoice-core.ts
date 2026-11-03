import 'server-only';

import { prisma, BillingInvoiceStatus } from '@smartatende/database';

/**
 * Núcleo anti cobrança duplicada (fatura/competência).
 *
 * A Stripe é a autoridade do estado REAL de cada fatura; esta camada
 * mantém um espelho 1:1 (`BillingInvoice`) com regras que protegem contra
 * os dois perigos clássicos de cobrança recorrente:
 *
 * 1. Eventos fora de ordem / replays — um `invoice.payment_failed` que
 *    chega DEPOIS do `invoice.paid` da mesma fatura NÃO regride o estado
 *    (transições monotônicas decididas pelo estado persistido, nunca pela
 *    ordem de chegada). PAID só sai para REFUNDED.
 * 2. Cobranças concorrentes — antes de qualquer tentativa o chamador
 *    CONQUISTA um lease (CAS atômico em `updateMany`); uma segunda
 *    tentativa simultânea da mesma fatura não inicia. A contagem de
 *    tentativas compõe a chave de idempotência da Stripe, então repetir a
 *    MESMA tentativa nunca cria uma cobrança nova, e tentar de novo após
 *    uma recusa é um novo attempt legítimo (política de retry preservada).
 *
 * Regras de escrita (todas em CAS sobre o status atual — uma corrida só
 * tem UM vencedor):
 * - criar: `create` com catch de P2002 (o vencedor decide);
 * - transicionar: `updateMany where stripeInvoiceId AND status = atual`.
 */

/** Mapa status Stripe → status do espelho. */
export const INVOICE_STATUS_FROM_STRIPE: Record<string, BillingInvoiceStatus> = {
  draft: BillingInvoiceStatus.DRAFT,
  open: BillingInvoiceStatus.OPEN,
  paid: BillingInvoiceStatus.PAID,
  void: BillingInvoiceStatus.VOID,
  uncollectible: BillingInvoiceStatus.UNCOLLECTIBLE,
};

/** Tempo do lease de tentativa de cobrança (janela anti clique-duplo). */
export const INVOICE_CHARGE_LEASE_MS = 120_000;

/** Status nos quais NENHUMA nova tentativa de cobrança pode ser iniciada. */
export const INVOICE_SETTLED_STATUSES: readonly BillingInvoiceStatus[] = [
  BillingInvoiceStatus.PAID,
  BillingInvoiceStatus.REFUNDED,
  BillingInvoiceStatus.VOID,
];

/** Fatia de uma fatura da Stripe que o espelho guarda (sem payload além
 * do necessário — LGPD: nada de itens, nome do cliente nem URLs). */
export type StripeInvoiceSnapshot = {
  stripeInvoiceId: string;
  stripeSubscriptionId: string | null;
  /** Competência: início do período cobrado (epoch, segundos). */
  periodStart: number | null;
  periodEnd: number | null;
  /** Emissão da fatura na Stripe (epoch, segundos). */
  issuedAt: number | null;
  amountDueCents: number;
  currency: string | null;
  /** status Stripe: draft | open | paid | void | uncollectible. */
  status: string;
  /** Vencimento (epoch, segundos). */
  dueDate: number | null;
  /** Confirmação real do pagamento (epoch, segundos). */
  paidAt: number | null;
};

function epochToDate(epoch: number | null): Date | null {
  return epoch ? new Date(epoch * 1000) : null;
}

/**
 * Fatia de uma fatura da Stripe (objeto SDK) → snapshot do espelho.
 * Rascunho (draft) não é fatura cobrável — devolve null.
 */
export function snapshotFromStripeInvoice(
  invoice: {
    id: string;
    status: string | null;
    parent?: {
      subscription_details?: { subscription?: string | { id: string } | null } | null;
    } | null;
    created?: number | null;
    period_start?: number | null;
    period_end?: number | null;
    amount_due?: number | null;
    currency?: string | null;
    due_date?: number | null;
    status_transitions?: { paid_at: number | null } | null;
  } | null,
): StripeInvoiceSnapshot | null {
  if (!invoice) return null;
  if (!invoice.id) return null; // sem id Stripe não há como espelhar
  if (invoice.status === 'draft') return null;
  const subscription = invoice.parent?.subscription_details?.subscription;
  return {
    stripeInvoiceId: invoice.id,
    stripeSubscriptionId: typeof subscription === 'string' ? subscription : null,
    periodStart: invoice.period_start ?? null,
    periodEnd: invoice.period_end ?? null,
    issuedAt: invoice.created ?? null,
    amountDueCents: invoice.amount_due ?? 0,
    currency: invoice.currency ?? null,
    status: invoice.status ?? 'unknown',
    dueDate: invoice.due_date ?? null,
    paidAt: invoice.status_transitions?.paid_at ?? null,
  };
}

/**
 * Próximo status do espelho — REGRA PURA (unit-testável sem banco).
 * `refunded` marca estorno/chargeback confirmado na Stripe.
 * Retorna null quando o evento não deve alterar nada (out-of-order/no-op).
 */
export function decideInvoiceTransition(
  current: BillingInvoiceStatus | null,
  incoming: BillingInvoiceStatus | null,
  refunded = false,
): BillingInvoiceStatus | null {
  if (refunded) {
    // Estorno só transforma fatura QUITADA — nunca "reabre" nada.
    return current === BillingInvoiceStatus.PAID ? BillingInvoiceStatus.REFUNDED : null;
  }
  if (incoming === null) return null;

  // PAID é terminal para cobrança: nada (nem um payment_failed tardio)
  // regride uma fatura quitada — exceto estorno, tratado acima.
  if (current === BillingInvoiceStatus.PAID || current === BillingInvoiceStatus.REFUNDED) {
    return null;
  }

  switch (incoming) {
    case BillingInvoiceStatus.PAID:
      return BillingInvoiceStatus.PAID;
    case BillingInvoiceStatus.OPEN:
      return current === BillingInvoiceStatus.OPEN ? null : BillingInvoiceStatus.OPEN;
    case BillingInvoiceStatus.VOID:
      return current === BillingInvoiceStatus.VOID ? null : BillingInvoiceStatus.VOID;
    case BillingInvoiceStatus.UNCOLLECTIBLE:
      return current === BillingInvoiceStatus.UNCOLLECTIBLE
        ? null
        : BillingInvoiceStatus.UNCOLLECTIBLE;
    case BillingInvoiceStatus.DRAFT:
      return current === BillingInvoiceStatus.DRAFT ? null : BillingInvoiceStatus.DRAFT;
    default:
      return current === null ? incoming : null;
  }
}

export type InvoiceSyncResult = {
  /** true quando a escrita mudou o espelho; false = no-op/out-of-order. */
  applied: boolean;
  /** Status persistido após a operação (o vencedor da corrida, quando houver). */
  status: BillingInvoiceStatus;
};

/**
 * Aplica um snapshot da Stripe ao espelho com transição monotônica.
 * Idempotente por valor e por corrida: replays e processamento em
 * paralelo do MESMO estado não duplicam nada e só um vencedor escreve.
 */
export async function syncInvoiceRecord(
  tenantId: string,
  invoice: StripeInvoiceSnapshot,
  refunded = false,
): Promise<InvoiceSyncResult> {
  const incoming = INVOICE_STATUS_FROM_STRIPE[invoice.status] ?? null;
  const paidAt =
    incoming === BillingInvoiceStatus.PAID ? (invoice.paidAt ?? Date.now() / 1000) : null;

  const existing = await prisma.billingInvoice.findUnique({
    where: { stripeInvoiceId: invoice.stripeInvoiceId },
    select: { status: true },
  });

  if (!existing) {
    const next = decideInvoiceTransition(null, incoming, refunded);
    if (next === null) {
      return { applied: false, status: incoming ?? BillingInvoiceStatus.OPEN };
    }
    try {
      const created = await prisma.billingInvoice.create({
        data: {
          tenantId,
          stripeInvoiceId: invoice.stripeInvoiceId,
          stripeSubscriptionId: invoice.stripeSubscriptionId,
          periodStart: epochToDate(invoice.periodStart),
          periodEnd: epochToDate(invoice.periodEnd),
          issuedAt: epochToDate(invoice.issuedAt),
          amountDueCents: invoice.amountDueCents,
          currency: invoice.currency ?? 'BRL',
          status: next,
          dueDate: epochToDate(invoice.dueDate),
          paidAt: epochToDate(paidAt),
          refundedAt: next === BillingInvoiceStatus.REFUNDED ? new Date() : null,
        },
      });
      return { applied: true, status: created.status };
    } catch (error) {
      // Corrida na criação (P2002: outra escrita criou antes) — ou colisão
      // da unicidade (tenantId, periodStart): o vencedor decide. Volta a
      // decidir contra a linha vencedora.
      const raceWinner = await prisma.billingInvoice.findUnique({
        where: { stripeInvoiceId: invoice.stripeInvoiceId },
        select: { status: true },
      });
      if (raceWinner) {
        const applied = await applyTransition(tenantId, invoice, raceWinner.status, refunded);
        return applied;
      }
      // Unicidade de competência colidiu com OUTRA fatura (periodStart
      // igual, ex.: fatura manual do Dashboard no mesmo período): a linha
      // existente permanece a autoridade local; a Stripe segue dona da
      // verdade nas leituras. Nunca lança — webhook não pode cair por isso.
      console.warn(
        `[billing] fatura ${invoice.stripeInvoiceId} do tenant ${tenantId} colidiu com competência existente — espelho mantém a linha anterior.`,
        error instanceof Error ? error.message : error,
      );
      return { applied: false, status: incoming ?? BillingInvoiceStatus.OPEN };
    }
  }

  return applyTransition(tenantId, invoice, existing.status, refunded);
}

async function applyTransition(
  tenantId: string,
  invoice: StripeInvoiceSnapshot,
  current: BillingInvoiceStatus,
  refunded: boolean,
): Promise<InvoiceSyncResult> {
  const incoming = INVOICE_STATUS_FROM_STRIPE[invoice.status] ?? null;
  const next = decideInvoiceTransition(current, incoming, refunded);
  if (next === null) {
    return { applied: false, status: current };
  }
  const paidAt = next === BillingInvoiceStatus.PAID ? (invoice.paidAt ?? Date.now() / 1000) : null;

  // CAS sobre o status lido: se outra escrita venceu a corrida no meio,
  // esta não mexe (o vencedor já aplicou o estado mais novo).
  const updated = await prisma.billingInvoice.updateMany({
    where: { stripeInvoiceId: invoice.stripeInvoiceId, status: current },
    data: {
      tenantId,
      stripeSubscriptionId: invoice.stripeSubscriptionId,
      periodStart: epochToDate(invoice.periodStart),
      periodEnd: epochToDate(invoice.periodEnd),
      issuedAt: epochToDate(invoice.issuedAt),
      amountDueCents: invoice.amountDueCents,
      currency: invoice.currency ?? 'BRL',
      status: next,
      dueDate: epochToDate(invoice.dueDate),
      // PAID: confirmação real; REFUNDED: data do estorno; demais: mantém.
      ...(next === BillingInvoiceStatus.PAID ? { paidAt: epochToDate(paidAt) } : {}),
      refundedAt: next === BillingInvoiceStatus.REFUNDED ? new Date() : null,
      // Fatura quitada (ou anulada): lease pendente perde o sentido.
      ...(INVOICE_SETTLED_STATUSES.includes(next) ? { chargeLeaseUntil: null } : {}),
    },
  });

  if (updated.count === 1) return { applied: true, status: next };

  const winner = await prisma.billingInvoice.findUnique({
    where: { stripeInvoiceId: invoice.stripeInvoiceId },
    select: { status: true },
  });
  return { applied: false, status: winner?.status ?? current };
}

/**
 * Conquista o lease de tentativa de cobrança da fatura (CAS atômico).
 * true = esta chamada pode cobrar (e incrementa attemptCount); false =
 * outra tentativa está em andamento ou a fatura não está OPEN.
 */
export async function claimInvoiceChargeLease(
  stripeInvoiceId: string,
  leaseMs: number = INVOICE_CHARGE_LEASE_MS,
): Promise<boolean> {
  const claimed = await prisma.billingInvoice.updateMany({
    where: {
      stripeInvoiceId,
      status: BillingInvoiceStatus.OPEN,
      OR: [{ chargeLeaseUntil: null }, { chargeLeaseUntil: { lt: new Date() } }],
    },
    data: {
      chargeLeaseUntil: new Date(Date.now() + leaseMs),
      attemptCount: { increment: 1 },
    },
  });
  return claimed.count === 1;
}

/** Devolve o nº da tentativa corrente (compõe a idempotency key da Stripe). */
export async function getInvoiceChargeAttemptCount(stripeInvoiceId: string): Promise<number> {
  const row = await prisma.billingInvoice.findUnique({
    where: { stripeInvoiceId },
    select: { attemptCount: true },
  });
  return row?.attemptCount ?? 0;
}

/** Libera o lease (fim da tentativa, sucesso OU recusa). */
export async function releaseInvoiceChargeLease(stripeInvoiceId: string): Promise<void> {
  await prisma.billingInvoice.updateMany({
    where: { stripeInvoiceId },
    data: { chargeLeaseUntil: null },
  });
}

/**
 * A competência de uma assinatura/tenant já foi quitada (ou estornada)?
 * Fonte local imediata — a confirmação definitiva é sempre a Stripe
 * (o chamador verifica as DUAS antes de cobrar).
 */
export async function isTenantPeriodSettled(
  tenantId: string,
  periodStart: Date | null,
): Promise<boolean> {
  if (!periodStart) return false;
  const row = await prisma.billingInvoice.findFirst({
    where: {
      tenantId,
      periodStart,
      status: { in: [BillingInvoiceStatus.PAID, BillingInvoiceStatus.REFUNDED] },
    },
    select: { id: true },
  });
  return row !== null;
}

/** Linhas do espelho de um tenant (histórico financeiro completo). */
export async function listTenantInvoiceRows(tenantId: string) {
  return prisma.billingInvoice.findMany({
    where: { tenantId },
    orderBy: [{ periodStart: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
  });
}

/** Sincroniza em lote (auto-cura de leitura da área Financeiro): aplica
 * cada snapshot com as MESMAS regras monotônicas do webhook e devolve o
 * espelho atualizado. Nunca lança — leitura nunca derruba a página. */
export async function syncInvoiceRecordsBatch(
  tenantId: string,
  invoices: StripeInvoiceSnapshot[],
): Promise<{ applied: number; skipped: number }> {
  let applied = 0;
  let skipped = 0;
  for (const invoice of invoices) {
    try {
      const result = await syncInvoiceRecord(tenantId, invoice);
      if (result.applied) applied += 1;
      else skipped += 1;
    } catch (error) {
      console.error(
        `[billing] falha ao sincronizar fatura ${invoice.stripeInvoiceId} (${tenantId}):`,
        error,
      );
      skipped += 1;
    }
  }
  return { applied, skipped };
}

/** Marca estorno confirmado: só transforma PAID → REFUNDED (CAS). */
export async function markInvoiceRefunded(
  stripeInvoiceId: string,
): Promise<{ applied: boolean; status: BillingInvoiceStatus | null }> {
  const row = await prisma.billingInvoice.findUnique({
    where: { stripeInvoiceId },
    select: { status: true },
  });
  if (!row) return { applied: false, status: null };
  const next = decideInvoiceTransition(row.status, null, true);
  if (next === null) return { applied: false, status: row.status };

  const updated = await prisma.billingInvoice.updateMany({
    where: { stripeInvoiceId, status: row.status },
    data: { status: next, refundedAt: new Date() },
  });
  if (updated.count === 1) return { applied: true, status: next };
  return { applied: false, status: row.status };
}
