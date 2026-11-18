import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle, cn } from '@smartatende/ui';
import {
  Clock3,
  Gauge,
  MessagesSquare,
  ShoppingCart,
  Star,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

import { ConversationChart } from '@/components/painel/conversation-chart';
import { ConversationRow } from '@/components/painel/conversation-row';
import { IntelligenceTeaser } from '@/components/painel/intelligence/dashboard-teaser';
import { PlansSection } from '@/components/painel/plans-section';
import {
  getConversationsPerDay,
  getDashboardStats,
  getIndicators,
  getRecentConversations,
  requireTenantSession,
} from '@/lib/analytics';
import {
  CHART_PERIODS,
  DEFAULT_CHART_PERIOD_DAYS,
  RESPONSE_TARGET_SECONDS,
  barRatio,
  clamp,
  formatCount,
  formatDurationMinutes,
  formatPercent,
  formatRating,
  type ChartPeriodDays,
} from '@/lib/analytics-core';
import { formatPrice } from '@/lib/format';

export const metadata: Metadata = { title: 'Visão geral' };

type SearchParams = Promise<{ periodo?: string | string[]; checkout?: string | string[] }>;

/** Lê ?periodo=7|30|90 com validação estrita (default 30). */
async function parsePeriod(searchParams: SearchParams): Promise<ChartPeriodDays> {
  const params = await searchParams;
  const raw = Array.isArray(params.periodo) ? params.periodo[0] : params.periodo;
  if (raw === '7' || raw === '30' || raw === '90') return Number(raw) as ChartPeriodDays;
  return DEFAULT_CHART_PERIOD_DAYS;
}

/** Lê ?checkout=ok|cancelado (redirects de sucesso/cancelamento da Stripe). */
async function parseCheckout(searchParams: SearchParams): Promise<'ok' | 'cancelado' | null> {
  const params = await searchParams;
  const raw = Array.isArray(params.checkout) ? params.checkout[0] : params.checkout;
  if (raw === 'ok' || raw === 'cancelado') return raw;
  return null;
}

/** Selo de crescimento: verde quando ≥ 0, vermelho quando negativo, "—" sem base. */
function GrowthBadge({ growth }: { growth: number | null }) {
  if (growth === null) {
    return (
      <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">
        —
      </span>
    );
  }
  const positive = growth >= 0;
  const Icon = positive ? TrendingUp : TrendingDown;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold',
        positive ? 'bg-primary/15 text-primary' : 'bg-destructive/15 text-destructive',
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {formatPercent(Math.abs(growth))}
    </span>
  );
}

/** Card de KPI: total real do período + crescimento vs. anterior. */
function KpiCard({
  label,
  value,
  growth,
  icon: Icon,
}: {
  label: string;
  value: string;
  growth: number | null;
  icon: LucideIcon;
}) {
  return (
    <Card className="border-border/60 bg-card/60">
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="mt-2 truncate text-2xl font-bold tracking-tight sm:text-3xl">{value}</p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <GrowthBadge growth={growth} />
              <span className="text-xs text-muted-foreground">vs. 30 dias anteriores</span>
            </div>
          </div>
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <Icon className="size-5" aria-hidden="true" />
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

/** Indicador com barra de progresso real (valores calculados no servidor). */
function IndicatorCard({
  label,
  value,
  bar,
  barColor,
  caption,
  icon: Icon,
}: {
  label: string;
  value: string;
  bar: number; // 0..1
  barColor?: string;
  caption: string;
  icon: LucideIcon;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-card/60 p-4">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        <p className="truncate text-sm">{label}</p>
      </div>
      <p className="mt-2 text-xl font-bold tracking-tight">{value}</p>
      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted" role="presentation">
        <div
          className={cn('h-full rounded-full', barColor ?? 'bg-primary')}
          style={{ width: `${Math.round(bar * 100)}%` }}
        />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{caption}</p>
    </div>
  );
}

/**
 * Visão geral (Fase 4): KPIs, gráfico por período, indicadores e conversas
 * recentes — tudo calculado do banco do TENANT logado (nunca dados fake).
 */
export default async function VisaoGeralPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireTenantSession();
  const tenantId = user.tenant.id;
  const [periodDays, checkoutStatus] = await Promise.all([
    parsePeriod(searchParams),
    parseCheckout(searchParams),
  ]);

  const [stats, buckets, indicators, recent] = await Promise.all([
    getDashboardStats(tenantId),
    getConversationsPerDay(tenantId, periodDays),
    getIndicators(tenantId),
    getRecentConversations(tenantId, 6),
  ]);

  const totalPeriod = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  const averagePerDay = totalPeriod / periodDays;
  const peak = buckets.reduce((best, bucket) => (bucket.count > best.count ? bucket : best));

  const firstName = user.name.trim().split(/\s+/)[0] ?? user.name;
  // Fuso EXPLÍCITO: o container roda em UTC — sem timeZone, a saudação
  // mostra o dia seguinte para o Brasil entre 21h e 0h (BRT).
  const todayLabel = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'America/Sao_Paulo',
  }).format(new Date());
  const capitalizedToday = todayLabel.charAt(0).toUpperCase() + todayLabel.slice(1);

  // Barras dos indicadores com escala coerente (0..1):
  const responseBar =
    indicators.responseRate.percent !== null ? indicators.responseRate.percent / 100 : 0;
  const avgResponseBar =
    indicators.avgResponseMinutes !== null
      ? 1 - clamp(indicators.avgResponseMinutes / (RESPONSE_TARGET_SECONDS / 60), 0, 1)
      : 0;
  const satisfactionBar =
    indicators.satisfaction.avg !== null ? indicators.satisfaction.avg / 5 : 0;
  const growthBar =
    indicators.monthlyGrowth !== null ? barRatio(Math.abs(indicators.monthlyGrowth), 50) : 0;

  return (
    <div className="space-y-6">
      {/* Saudação */}
      <section aria-label="Saudação">
        <p className="text-sm text-muted-foreground">{capitalizedToday}</p>
        <h2 className="mt-1 text-2xl font-bold tracking-tight sm:text-3xl">Olá, {firstName} 👋</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Aqui está o resumo do atendimento da {user.tenant.name}.
        </p>
      </section>

      {/* Planos */}
      <PlansSection user={user} checkoutStatus={checkoutStatus} />

      {/* Central de Inteligência (Fase 6): atividade real da IA */}
      <IntelligenceTeaser tenantId={tenantId} />

      {/* KPIs */}
      <section
        aria-label="Indicadores do período"
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <KpiCard
          label="Conversas"
          value={formatCount(stats.conversations.current)}
          growth={stats.conversations.growth}
          icon={MessagesSquare}
        />
        <KpiCard
          label="Leads"
          value={formatCount(stats.leads.current)}
          growth={stats.leads.growth}
          icon={Users}
        />
        <KpiCard
          label="Vendas"
          value={formatCount(stats.sales.current)}
          growth={stats.sales.growth}
          icon={ShoppingCart}
        />
        <KpiCard
          label="Receita"
          value={formatPrice(stats.revenue.current)}
          growth={stats.revenue.growth}
          icon={Wallet}
        />
      </section>

      {/* Gráfico + indicadores */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="border-border/60 bg-card/60 lg:col-span-2">
          <CardHeader className="gap-3 border-b border-border/60">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle>Conversas por dia</CardTitle>
              <div
                role="group"
                aria-label="Período do gráfico"
                className="flex rounded-lg border border-border bg-muted/40 p-0.5"
              >
                {CHART_PERIODS.map((days) => {
                  const active = days === periodDays;
                  return (
                    <Link
                      key={days}
                      href={
                        days === DEFAULT_CHART_PERIOD_DAYS ? '/painel' : `/painel?periodo=${days}`
                      }
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                        active
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {days} dias
                    </Link>
                  );
                })}
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-4">
            <ConversationChart key={periodDays} data={buckets} />

            <dl className="mt-4 grid grid-cols-3 gap-4 border-t border-border/60 pt-4">
              <div>
                <dt className="text-xs text-muted-foreground">Total no período</dt>
                <dd className="mt-1 text-lg font-bold tracking-tight">
                  {formatCount(totalPeriod)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Média por dia</dt>
                <dd className="mt-1 text-lg font-bold tracking-tight">
                  {averagePerDay.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Melhor dia</dt>
                <dd className="mt-1 truncate text-lg font-bold tracking-tight">
                  {totalPeriod > 0 ? `${peak.count} (${peak.label})` : '—'}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card className="flex flex-col border-border/60 bg-card/60">
          <CardHeader className="border-b border-border/60">
            <CardTitle>Indicadores</CardTitle>
          </CardHeader>
          <CardContent className="grid flex-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-1">
            <IndicatorCard
              label="Taxa de resposta"
              value={formatPercent(indicators.responseRate.percent)}
              bar={responseBar}
              caption={
                indicators.responseRate.total > 0
                  ? `${indicators.responseRate.answered} de ${indicators.responseRate.total} conversas respondidas`
                  : 'Sem conversas nos últimos 30 dias'
              }
              icon={Gauge}
            />
            <IndicatorCard
              label="Tempo médio de resposta"
              value={formatDurationMinutes(indicators.avgResponseMinutes)}
              bar={avgResponseBar}
              caption={
                indicators.avgResponseMinutes !== null
                  ? 'Meta: responder em menos de 5 minutos'
                  : 'Sem respostas medidas nos últimos 30 dias'
              }
              icon={Clock3}
            />
            <IndicatorCard
              label="Satisfação"
              value={
                indicators.satisfaction.avg !== null
                  ? `${formatRating(indicators.satisfaction.avg)}/5`
                  : '—'
              }
              bar={satisfactionBar}
              caption={
                indicators.satisfaction.count > 0
                  ? `${indicators.satisfaction.count} avaliação(ões) de clientes`
                  : 'Sem avaliações ainda'
              }
              icon={Star}
            />
            <IndicatorCard
              label="Crescimento mensal"
              value={formatPercent(indicators.monthlyGrowth)}
              bar={growthBar}
              {...(indicators.monthlyGrowth !== null && indicators.monthlyGrowth < 0
                ? { barColor: 'bg-destructive' }
                : {})}
              caption={
                indicators.monthlyGrowth !== null
                  ? 'Conversas vs. 30 dias anteriores'
                  : 'Sem base de comparação ainda'
              }
              icon={TrendingUp}
            />
          </CardContent>
        </Card>
      </div>

      {/* Conversas recentes */}
      <Card className="border-border/60 bg-card/60">
        <div className="flex items-center justify-between gap-4 border-b border-border/60 px-5 py-4">
          <CardTitle>Conversas recentes</CardTitle>
          <Link
            href="/painel/conversas"
            className="text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 rounded"
          >
            Ver todas
          </Link>
        </div>
        {recent.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
            <p className="text-sm font-medium text-foreground">Nenhuma conversa ainda</p>
            <p className="text-xs text-muted-foreground">
              Quando clientes conversarem com sua IA, elas aparecem aqui.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border/50 px-2 py-1">
            {recent.map((conversation) => (
              <ConversationRow key={conversation.id} conversation={conversation} />
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
