import Link from 'next/link';

import { prisma } from '@smartatende/database';

import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { FinanceiroRefreshButton } from '@/components/admin/financeiro-refresh';
import { formatDate } from '@/lib/admin/admin-format';
import {
  CHARGE_STATUS_LABELS,
  INTERVAL_LABELS,
  PAYOUT_STATUS_LABELS,
  SUBSCRIPTION_STATUS_LABELS,
  formatStripeAmount,
  getStripeFinancialOverview,
  listStripePayments,
  listStripePayouts,
  listStripeSubscriptions,
  type StripeFinancialOverview,
  type StripePaymentRow,
  type StripePayoutRow,
  type StripeSubscriptionRow,
} from '@/lib/admin/financeiro-core';
import { getStripe } from '@/lib/billing/stripe';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Financeiro' };

type SearchParams = Promise<{
  tab?: string | string[];
  q?: string | string[];
  status?: string | string[];
  plan?: string | string[];
  period?: string | string[];
  page?: string | string[];
}>;

const PAGE_SIZE = 20;
const TABS = [
  { value: 'assinaturas', label: 'Assinaturas' },
  { value: 'pagamentos', label: 'Pagamentos' },
  { value: 'payouts', label: 'Saques' },
] as const;

const STRIPE_ERROR_MESSAGE =
  'Não foi possível consultar os dados da Stripe no momento. Tente novamente.';

function parseTab(raw: string | string[] | undefined): 'assinaturas' | 'pagamentos' | 'payouts' {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'assinaturas' || value === 'pagamentos' || value === 'payouts') return value;
  return 'assinaturas';
}

function parseSingle(raw: string | string[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim().slice(0, 200);
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function parsePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

/** Erro amigável por família (spec §9) — a página nunca derruba. */
function StripeErrorCard({ section }: { section: string }) {
  return (
    <AdminEmpty title={STRIPE_ERROR_MESSAGE} hint={`Falha ao consultar ${section} na Stripe.`} />
  );
}

/** Abas de filtro preservando a aba ativa (q e página são zerados, como
 * nas demais páginas admin). */
function FilterTabs({
  tab,
  param,
  options,
  selected,
}: {
  tab: string;
  param: 'status' | 'plan' | 'period';
  options: { value: string; label: string }[];
  selected: string | undefined;
}) {
  if (options.length === 0) return null;
  return (
    <nav aria-label={`Filtrar por ${param}`} className="flex flex-wrap gap-1">
      {options.map((option) => {
        const href = option.value
          ? `/admin/financeiro?tab=${tab}&${param}=${encodeURIComponent(option.value)}`
          : `/admin/financeiro?tab=${tab}`;
        return (
          <Link
            key={option.value || 'all'}
            href={href}
            aria-current={(selected ?? '') === option.value ? 'page' : undefined}
            className={
              (selected ?? '') === option.value
                ? 'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground'
                : 'rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground'
            }
          >
            {option.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Cards de resumo financeiro (spec §1). */
function SummaryCards({ overview }: { overview: StripeFinancialOverview }) {
  const { lastPayout } = overview;
  const cards = [
    {
      label: 'Disponível',
      value: formatStripeAmount(overview.availableCents, overview.currency),
      detail: 'saldo liberado na conta',
    },
    {
      label: 'Pendente',
      value: formatStripeAmount(overview.pendingCents, overview.currency),
      detail: 'ainda em processamento',
    },
    {
      label: 'Total',
      value: formatStripeAmount(overview.totalCents, overview.currency),
      detail: 'disponível + pendente',
    },
    { label: 'Moeda', value: overview.currency.toUpperCase(), detail: 'moeda da conta Stripe' },
    {
      label: 'Próximo payout',
      value: overview.nextPayoutLabel ?? '—',
      detail: overview.nextPayoutLabel
        ? 'intervalo automático da conta'
        : 'a conta não expõe a programação',
    },
    {
      label: 'Último payout',
      value: lastPayout ? formatStripeAmount(lastPayout.amountCents, lastPayout.currency) : '—',
      detail: lastPayout
        ? `${lastPayout.statusLabel} · ${formatDate(lastPayout.arrivalDate)}`
        : 'nenhum saque registrado',
    },
  ] as const;

  return (
    <section
      aria-label="Resumo financeiro"
      className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
    >
      {cards.map((card) => (
        <div key={card.label} className="rounded-2xl border border-border/60 bg-card/60 p-4">
          <span className="block text-xs font-medium text-muted-foreground">{card.label}</span>
          <span className="mt-1 block text-xl font-bold tracking-tight sm:text-2xl">
            {card.value}
          </span>
          <span className="mt-1 block text-xs text-muted-foreground">{card.detail}</span>
        </div>
      ))}
    </section>
  );
}

function SubscriptionRows({ rows }: { rows: StripeSubscriptionRow[] }) {
  if (rows.length === 0) return <AdminEmpty title="Nenhuma assinatura encontrada" />;
  return (
    <AdminList>
      {rows.map((row) => (
        <div key={row.id} className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3">
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
              {row.customerName ?? row.customerEmail ?? 'Cliente sem nome'}
              {row.planCode && <AdminBadge variant="outline">{row.planCode}</AdminBadge>}
              <AdminBadge
                variant={
                  row.status === 'active'
                    ? 'default'
                    : row.status === 'past_due' || row.status === 'unpaid'
                      ? 'destructive'
                      : 'outline'
                }
              >
                {row.statusLabel}
              </AdminBadge>
              {row.cancelAtPeriodEnd && row.status !== 'canceled' && (
                <AdminBadge variant="secondary">Cancela no fim do período</AdminBadge>
              )}
            </span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {row.productName ?? '—'}
              {' · '}
              {formatStripeAmount(row.priceCents, row.currency)}
              {row.intervalLabel ? `/${row.intervalLabel.toLowerCase()}` : ''}
              {' · criada em '}
              {formatDate(row.createdDate)}
              {row.nextChargeDate && ` · próxima cobrança ${formatDate(row.nextChargeDate)}`}
            </span>
            <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground/70">
              {row.id}
              {row.customerEmail && ` · ${row.customerEmail}`}
            </span>
          </span>
        </div>
      ))}
    </AdminList>
  );
}

function PaymentsTable({ rows }: { rows: StripePaymentRow[] }) {
  if (rows.length === 0) return <AdminEmpty title="Nenhum pagamento encontrado" />;
  return (
    <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card/60">
      <table className="w-full min-w-[720px] text-left text-sm">
        <thead>
          <tr className="border-b border-border/60 text-xs text-muted-foreground">
            <th className="px-3 py-2.5 font-medium">Cobrança</th>
            <th className="px-3 py-2.5 font-medium">Cliente</th>
            <th className="px-3 py-2.5 font-medium">Valor</th>
            <th className="px-3 py-2.5 font-medium">Status</th>
            <th className="px-3 py-2.5 font-medium">Método</th>
            <th className="px-3 py-2.5 font-medium">Data</th>
            <th className="px-3 py-2.5 font-medium">Fatura</th>
            <th className="px-3 py-2.5 font-medium">Assinatura</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/40">
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="px-3 py-2.5 font-mono text-xs">{row.id}</td>
              <td className="px-3 py-2.5">
                <span className="block truncate text-xs">{row.customerName ?? '—'}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {row.customerEmail ?? '—'}
                </span>
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                {formatStripeAmount(row.amountCents, row.currency)}
              </td>
              <td className="px-3 py-2.5">
                <AdminBadge
                  variant={
                    row.status === 'succeeded'
                      ? 'default'
                      : row.status === 'refunded'
                        ? 'secondary'
                        : row.status === 'failed'
                          ? 'destructive'
                          : 'outline'
                  }
                >
                  {row.statusLabel}
                </AdminBadge>
              </td>
              <td className="px-3 py-2.5 text-xs">{row.methodLabel ?? '—'}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                {formatDate(row.createdDate)}
              </td>
              <td className="px-3 py-2.5 text-xs text-muted-foreground">{row.invoiceId ?? '—'}</td>
              <td className="px-3 py-2.5 font-mono text-xs">{row.subscriptionId ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PayoutsTable({ rows }: { rows: StripePayoutRow[] }) {
  if (rows.length === 0) return <AdminEmpty title="Nenhum saque registrado" />;
  return (
    <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card/60">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead>
          <tr className="border-b border-border/60 text-xs text-muted-foreground">
            <th className="px-3 py-2.5 font-medium">Saque</th>
            <th className="px-3 py-2.5 font-medium">Valor</th>
            <th className="px-3 py-2.5 font-medium">Status</th>
            <th className="px-3 py-2.5 font-medium">Criado</th>
            <th className="px-3 py-2.5 font-medium">Chegada prevista</th>
            <th className="px-3 py-2.5 font-medium">Destino</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/40">
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="px-3 py-2.5 font-mono text-xs">{row.id}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                {formatStripeAmount(row.amountCents, row.currency)}
              </td>
              <td className="px-3 py-2.5">
                <AdminBadge variant={row.statusVariant}>{row.statusLabel}</AdminBadge>
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                {formatDate(row.createdDate)}
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                {formatDate(row.arrivalDate)}
              </td>
              <td className="px-3 py-2.5 text-xs">
                {row.type ?? '—'}
                {row.method && row.method !== 'standard' ? ` · ${row.method}` : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Seção Financeiro (Stripe) — exclusiva do SUPER_ADMIN (layout). Dados
 * REAIS da Stripe via o client existente; nenhuma credencial no client e
 * nenhuma chamada de escrita (spec §10: saques display-only). */
export default async function AdminFinanceiroPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const tab = parseTab(params.tab);
  const q = parseSingle(params.q);
  const status = parseSingle(params.status);
  const plan = parseSingle(params.plan);
  const period = parseSingle(params.period);
  const page = parsePage(params.page);

  const stripe = getStripe();
  if (!stripe) {
    console.warn('[admin] financeiro: STRIPE_SECRET_KEY ausente — seção sem dados.');
    return (
      <div className="space-y-5">
        <AdminPageHeader
          title="Financeiro"
          description="Receita, assinaturas e saques direto da Stripe."
        />
        <StripeErrorCard section="o saldo" />
      </div>
    );
  }

  // Resumo sempre visível; cada família falha sozinha sem derrubar a página.
  let overview: StripeFinancialOverview | null = null;
  try {
    overview = await getStripeFinancialOverview(stripe);
  } catch (error) {
    console.error('[admin] financeiro: falha ao consultar o resumo da Stripe:', error);
  }

  let subscriptions: Awaited<ReturnType<typeof listStripeSubscriptions>> | null = null;
  let payments: Awaited<ReturnType<typeof listStripePayments>> | null = null;
  let payouts: Awaited<ReturnType<typeof listStripePayouts>> | null = null;

  if (tab === 'assinaturas') {
    try {
      subscriptions = await listStripeSubscriptions(stripe, {
        page,
        pageSize: PAGE_SIZE,
        q,
        status,
        plan,
        period,
      });
    } catch (error) {
      console.error('[admin] financeiro: falha ao listar assinaturas da Stripe:', error);
    }
  } else if (tab === 'pagamentos') {
    try {
      // Assinatura por customer vem do NOSSO banco (uma query) — a API
      // dahlia removeu a ligação direta cobrança→fatura/assinatura.
      const subscriptionsLocal = await prisma.subscription.findMany({
        where: { stripeCustomerId: { not: null } },
        select: { stripeCustomerId: true, stripeSubscriptionId: true },
      });
      const subscriptionByCustomer = new Map(
        subscriptionsLocal
          .filter((row) => row.stripeCustomerId && row.stripeSubscriptionId)
          .map((row) => [row.stripeCustomerId as string, row.stripeSubscriptionId as string]),
      );
      payments = await listStripePayments(
        stripe,
        { page, pageSize: PAGE_SIZE, q, status },
        subscriptionByCustomer,
      );
    } catch (error) {
      console.error('[admin] financeiro: falha ao listar pagamentos da Stripe:', error);
    }
  } else {
    try {
      payouts = await listStripePayouts(stripe, { page, pageSize: PAGE_SIZE, q, status });
    } catch (error) {
      console.error('[admin] financeiro: falha ao listar saques da Stripe:', error);
    }
  }

  const search = (
    <AdminSearchForm
      action="/admin/financeiro"
      defaultValue={q}
      placeholder="Buscar por cliente, e-mail ou ID"
    >
      {/* Preserva a aba ativa — o form nativo só envia `q`. */}
      <input type="hidden" name="tab" value={tab} />
    </AdminSearchForm>
  );

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Financeiro"
        description="Receita, assinaturas e saques direto da Stripe (somente leitura)."
        actions={<FinanceiroRefreshButton />}
      />

      {overview ? <SummaryCards overview={overview} /> : <StripeErrorCard section="o resumo" />}

      <nav aria-label="Seções do financeiro" className="flex flex-wrap gap-1">
        {TABS.map((item) => (
          <Link
            key={item.value}
            href={`/admin/financeiro?tab=${item.value}`}
            aria-current={tab === item.value ? 'page' : undefined}
            className={
              tab === item.value
                ? 'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground'
                : 'rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground'
            }
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {tab === 'assinaturas' && (
        <>
          {search}
          <FilterTabs
            tab={tab}
            param="status"
            selected={status}
            options={[
              { value: '', label: 'Todas' },
              ...Object.entries(SUBSCRIPTION_STATUS_LABELS)
                .filter(([value]) => ['active', 'trialing', 'past_due', 'canceled'].includes(value))
                .map(([value, label]) => ({ value, label })),
            ]}
          />
          {subscriptions && (
            <>
              <FilterTabs
                tab={tab}
                param="plan"
                selected={plan}
                options={[
                  { value: '', label: 'Todos os planos' },
                  ...subscriptions.planCodes.map((code) => ({ value: code, label: code })),
                ]}
              />
              <FilterTabs
                tab={tab}
                param="period"
                selected={period}
                options={[
                  { value: '', label: 'Toda periodicidade' },
                  ...subscriptions.periods.map((value) => ({
                    value,
                    label: INTERVAL_LABELS[value] ?? value,
                  })),
                ]}
              />
            </>
          )}
          {subscriptions ? (
            <>
              <SubscriptionRows rows={subscriptions.rows} />
              <AdminPagination
                page={page}
                pageSize={PAGE_SIZE}
                total={subscriptions.total}
                basePath="/admin/financeiro"
                searchParams={params}
              />
            </>
          ) : (
            <StripeErrorCard section="as assinaturas" />
          )}
        </>
      )}

      {tab === 'pagamentos' && (
        <>
          {search}
          <FilterTabs
            tab={tab}
            param="status"
            selected={status}
            options={[
              { value: '', label: 'Todas' },
              { value: 'succeeded', label: CHARGE_STATUS_LABELS.succeeded ?? 'Paga' },
              { value: 'pending', label: CHARGE_STATUS_LABELS.pending ?? 'Pendente' },
              { value: 'failed', label: CHARGE_STATUS_LABELS.failed ?? 'Falhou' },
              { value: 'refunded', label: 'Estornada' },
            ]}
          />
          {payments ? (
            <>
              <PaymentsTable rows={payments.rows} />
              <AdminPagination
                page={page}
                pageSize={PAGE_SIZE}
                total={payments.total}
                basePath="/admin/financeiro"
                searchParams={params}
              />
            </>
          ) : (
            <StripeErrorCard section="os pagamentos" />
          )}
        </>
      )}

      {tab === 'payouts' && (
        <>
          {search}
          <FilterTabs
            tab={tab}
            param="status"
            selected={status}
            options={[
              { value: '', label: 'Todos' },
              ...Object.entries(PAYOUT_STATUS_LABELS).map(([value, label]) => ({ value, label })),
            ]}
          />
          {payouts ? (
            <>
              <PayoutsTable rows={payouts.rows} />
              <AdminPagination
                page={page}
                pageSize={PAGE_SIZE}
                total={payouts.total}
                basePath="/admin/financeiro"
                searchParams={params}
              />
            </>
          ) : (
            <StripeErrorCard section="os saques" />
          )}
          <p className="text-xs text-muted-foreground">
            Saques são automáticos da Stripe (conta standard): esta lista é somente leitura — a
            programação fica no Dashboard da Stripe.
          </p>
        </>
      )}
    </div>
  );
}
