// ─── Faixa de KPIs da Inteligência Comercial (server) ───────────────
// Números REAIS do banco do tenant (getCommercialStats) — nunca fictícios.

import { Users, Flame, RefreshCcw, Recycle, Send, TrendingUp } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { formatCount, formatPercent } from '@/lib/analytics-core';
import { formatPrice } from '@/lib/format';
import { getCommercialStats } from '@/lib/commercial/stats';

function Kpi({
  label,
  value,
  icon: Icon,
  caption,
}: {
  label: string;
  value: string;
  icon: LucideIcon;
  caption?: string;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-card/60 p-4">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        <p className="truncate text-xs">{label}</p>
      </div>
      <p className="mt-2 text-xl font-bold tracking-tight">{value}</p>
      {caption ? <p className="mt-1 text-xs text-muted-foreground">{caption}</p> : null}
    </div>
  );
}

/** Faixa de KPIs dos últimos 30 dias (padrão). */
export async function CommercialKpiStrip({ tenantId }: { tenantId: string }) {
  const stats = await getCommercialStats(tenantId, { days: 30 });

  return (
    <section
      aria-label="Indicadores da inteligência comercial"
      className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6"
    >
      <Kpi label="Contatos" value={formatCount(stats.totalContacts)} icon={Users} />
      <Kpi
        label="Quentes"
        value={formatCount(stats.hot)}
        icon={Flame}
        caption={`${formatCount(stats.warm)} mornos · ${formatCount(stats.cold)} frios`}
      />
      <Kpi
        label="Em acompanhamento"
        value={formatCount(stats.inFollowUp)}
        icon={RefreshCcw}
        caption={`${formatCount(stats.followUpsSent)} enviados no período`}
      />
      <Kpi label="Recuperáveis" value={formatCount(stats.recoverable)} icon={Recycle} />
      <Kpi
        label="Convertidos"
        value={formatCount(stats.converted)}
        icon={TrendingUp}
        caption={
          stats.conversionRate !== null
            ? `Taxa ${formatPercent(stats.conversionRate)} (vs. novos)`
            : 'Sem base no período'
        }
      />
      <Kpi
        label="Receita atribuída"
        value={formatPrice(stats.attributedRevenueCents)}
        icon={Send}
        caption={`${formatCount(stats.attributedSales)} ${stats.attributedSales === 1 ? 'venda' : 'vendas'} vinculadas`}
      />
    </section>
  );
}
