import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { BillingInvoiceStatus, prisma } from '@smartatende/database';
import { Badge, buttonVariants } from '@smartatende/ui';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CircleDashed,
  Download,
  ExternalLink,
  Receipt,
  Wallet,
} from 'lucide-react';

import { CardsManager } from '@/components/painel/cards-manager';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { loadTenantFinanceiro, type TenantInvoiceRow } from '@/lib/billing/financeiro-core';
import { listTenantCards, type TenantCard } from '@/lib/billing/payment-methods';
import { BillingConfigError, getStripe } from '@/lib/billing/stripe';
import { formatPrice } from '@/lib/format';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Financeiro' };

const FINANCEIRO_GENERIC_ERROR =
  'Não foi possível carregar seus dados financeiros. Tente novamente em instantes.';

const CARDS_GENERIC_ERROR = 'Não foi possível carregar seus cartões. Tente novamente em instantes.';

/** Data em pt-BR (ex.: "05/10/2026"). */
function formatDateLabel(date: Date | null): string | null {
  if (!date) return null;
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

/** Competência curta (ex.: "out/2026"). */
function formatPeriodLabel(row: TenantInvoiceRow): string {
  if (!row.periodStart) return '—';
  return new Intl.DateTimeFormat('pt-BR', { month: 'short', year: 'numeric' }).format(
    row.periodStart,
  );
}

const INVOICE_STATUS_META: Record<
  BillingInvoiceStatus,
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  DRAFT: { label: 'Rascunho', variant: 'outline' },
  OPEN: { label: 'Em aberto', variant: 'destructive' },
  PAID: { label: 'Paga', variant: 'secondary' },
  VOID: { label: 'Anulada', variant: 'outline' },
  UNCOLLECTIBLE: { label: 'Inadimplente', variant: 'destructive' },
  REFUNDED: { label: 'Estornada', variant: 'outline' },
};

const SUBSCRIPTION_STATUS_META: Record<
  'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING',
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  ACTIVE: { label: 'Em dia', variant: 'secondary' },
  PAST_DUE: { label: 'Pagamento pendente', variant: 'destructive' },
  TRIALING: { label: 'Teste grátis', variant: 'default' },
  CANCELED: { label: 'Cancelada', variant: 'outline' },
};

/**
 * Área Financeiro do painel (substitui a antiga aba "Cartões"): visão
 * geral da assinatura, faturas com competência/vencimento/confirmação e
 * gestão do método de pagamento. Tudo lido no SERVIDOR escopado pelo
 * tenantId da sessão; a leitura sincroniza o espelho de faturas com a
 * Stripe (auto-cura com as mesmas regras monotônicas do webhook) e falha
 * de forma HONESTA quando a integração não responde — nunca inventa
 * estado.
 */
export default async function FinanceiroPage() {
  const user = await requireTenantSession();

  if (!canManageTenant(user.tenant.role)) {
    return (
      <FinanceiroShell title="Financeiro">
        <p className="text-sm text-muted-foreground">
          Seu perfil não tem permissão para gerenciar cobranças e faturas. Peça para o Dono, Admin
          ou Gerente.
        </p>
        <BackToPlans />
      </FinanceiroShell>
    );
  }

  const subscription = await prisma.subscription.findUnique({
    where: { tenantId: user.tenant.id },
    select: {
      status: true,
      stripeCustomerId: true,
      trialEndsAt: true,
      plan: { select: { name: true, priceCents: true } },
    },
  });
  // Sem linha de assinatura (ou sem customer Stripe) nunca houve checkout:
  // não há financeiro para gerenciar — volta para os planos.
  if (!subscription || !subscription.stripeCustomerId) {
    redirect('/painel#planos');
  }

  const stripe = getStripe();
  if (!stripe) {
    const error = new BillingConfigError();
    return (
      <FinanceiroShell title="Financeiro">
        <p className="text-sm text-muted-foreground">{error.message}</p>
        <BackToPlans />
      </FinanceiroShell>
    );
  }

  // Faturas + visão geral: degradação honesta — a página nunca quebra por
  // falha externa, mas nunca mostra estado que não existe.
  let financeiroError: string | null = null;
  let overview: Awaited<ReturnType<typeof loadTenantFinanceiro>>['overview'] | null = null;
  let invoices: TenantInvoiceRow[] = [];
  try {
    const loaded = await loadTenantFinanceiro(
      user.tenant.id,
      subscription.stripeCustomerId,
      stripe,
    );
    overview = loaded.overview;
    invoices = loaded.invoices;
  } catch (error) {
    console.error('[billing] falha ao carregar financeiro:', error);
    financeiroError =
      error instanceof BillingConfigError ? error.message : FINANCEIRO_GENERIC_ERROR;
  }

  let cards: TenantCard[] = [];
  let cardsError: string | null = null;
  try {
    cards = await listTenantCards(subscription.stripeCustomerId);
  } catch (error) {
    console.error('[billing] falha ao listar cartões:', error);
    cardsError = error instanceof BillingConfigError ? error.message : CARDS_GENERIC_ERROR;
  }

  return (
    <FinanceiroShell title="Financeiro">
      {financeiroError ? (
        <p
          role="alert"
          className="rounded-lg border border-border/60 px-3 py-2 text-sm text-muted-foreground"
        >
          {financeiroError}
        </p>
      ) : (
        overview && (
          <OverviewSection
            overview={overview}
            trialEndsLabel={formatDateLabel(subscription.trialEndsAt)}
          />
        )
      )}

      {overview && overview.overdue.length > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-4"
        >
          <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            Você tem {overview.overdue.length} fatura{overview.overdue.length > 1 ? 's' : ''}{' '}
            vencida{overview.overdue.length > 1 ? 's' : ''} sem pagamento. Quite com um dos cartões
            abaixo — seu acesso continua ativo.
          </p>
        </div>
      )}

      <InvoiceSection rows={invoices} />

      <section aria-label="Método de pagamento" className="space-y-3">
        <h3 className="text-base font-semibold tracking-tight">Método de pagamento</h3>
        <CardsManager
          cards={cards}
          cardsError={cardsError}
          status={subscription.status}
          trialEndsLabel={formatDateLabel(subscription.trialEndsAt)}
          planName={subscription.plan.name}
          planPriceCents={subscription.plan.priceCents}
          openInvoiceAmountCents={overview?.open[0]?.amountDueCents ?? null}
        />
      </section>
    </FinanceiroShell>
  );
}

/** Visão geral: situação, última mensalidade paga, próxima cobrança e
 * faturas em aberto — valores vindos do espelho sincronizado. */
function OverviewSection({
  overview,
  trialEndsLabel,
}: {
  overview: NonNullable<Awaited<ReturnType<typeof loadTenantFinanceiro>>['overview']>;
  trialEndsLabel: string | null;
}) {
  const statusMeta = SUBSCRIPTION_STATUS_META[overview.status];
  const periodLabel =
    overview.currentPeriodStart && overview.currentPeriodEnd
      ? `${formatDateLabel(overview.currentPeriodStart)} a ${formatDateLabel(overview.currentPeriodEnd)}`
      : '—';
  const nextSourceLabel =
    overview.nextCharge?.source === 'invoice' ? 'Fatura em aberto' : 'Próximo ciclo do plano';

  return (
    <section aria-label="Visão geral" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <div className="flex items-start justify-between gap-3 rounded-2xl border border-border/60 bg-card/60 p-5">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">Situação da assinatura</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
            <span className="text-sm font-medium">{overview.planName}</span>
          </div>
          <p className="mt-2 text-lg font-bold tracking-tight">
            {formatPrice(overview.planPriceCents)}
            <span className="text-sm font-normal text-muted-foreground">/mês</span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Período atual: {periodLabel}</p>
          {overview.trialEndsAt && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              Teste grátis até {trialEndsLabel}
            </p>
          )}
          {overview.cancelAtPeriodEnd && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              Cancelamento agendado para o fim do período.
            </p>
          )}
        </div>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
          <Wallet className="size-5" aria-hidden="true" />
        </span>
      </div>

      <div className="flex items-start justify-between gap-3 rounded-2xl border border-border/60 bg-card/60 p-5">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">Última mensalidade paga</p>
          {overview.lastPaid ? (
            <>
              <p className="mt-2 text-lg font-bold tracking-tight">
                {formatPrice(overview.lastPaid.amountDueCents)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Paga em {formatDateLabel(overview.lastPaid.paidAt) ?? '—'}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Competência: {formatPeriodLabel(overview.lastPaid)}
              </p>
            </>
          ) : (
            <p className="mt-2 text-lg font-bold tracking-tight">—</p>
          )}
        </div>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-400">
          <CheckCircle2 className="size-5" aria-hidden="true" />
        </span>
      </div>

      <div className="flex items-start justify-between gap-3 rounded-2xl border border-border/60 bg-card/60 p-5">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">Próxima cobrança</p>
          {overview.nextCharge ? (
            <>
              <p className="mt-2 text-lg font-bold tracking-tight">
                {formatPrice(overview.nextCharge.amountCents)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatDateLabel(overview.nextCharge.date) ?? 'Data a definir'}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">{nextSourceLabel}</p>
            </>
          ) : (
            <>
              <p className="mt-2 text-lg font-bold tracking-tight">—</p>
              <p className="mt-1 text-xs text-muted-foreground">Nenhuma cobrança prevista.</p>
            </>
          )}
        </div>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-400">
          <Receipt className="size-5" aria-hidden="true" />
        </span>
      </div>

      <div className="flex items-start justify-between gap-3 rounded-2xl border border-border/60 bg-card/60 p-5">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">Faturas em aberto</p>
          <p className="mt-2 text-lg font-bold tracking-tight">
            {overview.open.length === 0 ? 'Nenhuma' : `${overview.open.length} fatura(s)`}
          </p>
          {overview.open.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              {overview.overdue.length > 0
                ? `${overview.overdue.length} vencida(s) — quite para evitar novas tentativas.`
                : 'Nenhuma vencida.'}
            </p>
          )}
          {overview.refunded.length > 0 && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {overview.refunded.length} estornada(s) no histórico.
            </p>
          )}
        </div>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-rose-500/10 text-rose-600 ring-1 ring-rose-500/20 dark:text-rose-400">
          <CircleDashed className="size-5" aria-hidden="true" />
        </span>
      </div>
    </section>
  );
}

/** Histórico completo de faturas: competência, emissão, vencimento,
 * valor, status, confirmação do pagamento e links OFICIAIS da Stripe
 * (ver/baixar). Fatura paga NUNCA tem botão de cobrança — a gestão de
 * pagamento fica só no método de pagamento abaixo. */
function InvoiceSection({ rows }: { rows: TenantInvoiceRow[] }) {
  const sorted = [...rows].sort((a, b) => {
    const at = (a.periodStart ?? a.issuedAt)?.getTime() ?? 0;
    const bt = (b.periodStart ?? b.issuedAt)?.getTime() ?? 0;
    return bt - at;
  });

  return (
    <section aria-label="Faturas" className="space-y-3">
      <h3 className="text-base font-semibold tracking-tight">Faturas</h3>
      {sorted.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/70 p-6 text-center">
          <Receipt className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium">Nenhuma fatura ainda</p>
          <p className="mt-1 text-xs text-muted-foreground">
            As faturas aparecem aqui assim que a Stripe as emitir.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card/60">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-border/60 text-xs text-muted-foreground">
                <th scope="col" className="px-4 py-3 font-medium">
                  Competência
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Emissão
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Vencimento
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Valor
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Status
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Pago em
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Detalhes
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => {
                const statusMeta = INVOICE_STATUS_META[row.status];
                return (
                  <tr key={row.id} className="border-b border-border/40 last:border-0">
                    <td className="px-4 py-3 font-medium">{formatPeriodLabel(row)}</td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {formatDateLabel(row.issuedAt) ?? '—'}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {formatDateLabel(row.dueDate) ?? '—'}
                    </td>
                    <td className="px-4 py-3 font-medium">{formatPrice(row.amountDueCents)}</td>
                    <td className="px-4 py-3">
                      <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                      {row.status === BillingInvoiceStatus.OPEN && row.attemptCount > 0 && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {row.attemptCount} tentativa{row.attemptCount > 1 ? 's' : ''} de cobrança
                        </p>
                      )}
                      {row.status === BillingInvoiceStatus.REFUNDED && row.refundedAt && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Estornada em {formatDateLabel(row.refundedAt)}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {formatDateLabel(row.paidAt) ?? '—'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {row.hostedInvoiceUrl && (
                          <Link
                            href={row.hostedInvoiceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={buttonVariants({ variant: 'outline', size: 'sm' })}
                          >
                            <ExternalLink
                              className="size-3.5"
                              data-icon="inline-start"
                              aria-hidden="true"
                            />
                            Ver fatura
                          </Link>
                        )}
                        {row.invoicePdfUrl && (
                          <Link
                            href={row.invoicePdfUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                          >
                            <Download
                              className="size-3.5"
                              data-icon="inline-start"
                              aria-hidden="true"
                            />
                            Baixar
                          </Link>
                        )}
                        {!row.hostedInvoiceUrl && !row.invoicePdfUrl && (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Casca da página — mesma linha visual das outras seções do painel. */
function FinanceiroShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-6">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Assinatura, faturas e método de pagamento — dados reais sincronizados com a Stripe.
        </p>
      </section>
      {children}
    </div>
  );
}

function BackToPlans() {
  return (
    <Link
      href="/painel#planos"
      className={`${buttonVariants({ variant: 'ghost' })} mt-2 inline-flex`}
    >
      <ArrowLeft data-icon="inline-start" className="size-4" aria-hidden="true" />
      Voltar aos planos
    </Link>
  );
}
