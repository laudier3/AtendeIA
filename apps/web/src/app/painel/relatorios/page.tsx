import type { Metadata } from 'next';
import {
  Clock3,
  Inbox,
  MessagesSquare,
  Send,
  ShoppingCart,
  Star,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

import { ConversationChart } from '@/components/painel/conversation-chart';
import { getReportsData, requireTenantSession } from '@/lib/analytics';
import { formatCount, formatDurationMinutes, formatRating } from '@/lib/analytics-core';
import { formatPrice } from '@/lib/format';

export const metadata: Metadata = { title: 'Relatórios' };

/**
 * Relatórios (Fase 4): agregados reais das últimas 12 semanas do tenant —
 * totais, gráfico semanal e contatos mais ativos. Sem dados fake: quando
 * não há registros, os valores mostram zero/"—" com legenda honesta.
 */
export default async function RelatoriosPage() {
  const user = await requireTenantSession();
  const data = await getReportsData(user.tenant.id);

  const stats: Array<{ label: string; value: string; icon: LucideIcon }> = [
    {
      label: 'Conversas (12 semanas)',
      value: formatCount(data.totals.conversations),
      icon: MessagesSquare,
    },
    { label: 'Mensagens recebidas', value: formatCount(data.totals.messagesInbound), icon: Inbox },
    { label: 'Mensagens enviadas', value: formatCount(data.totals.messagesOutbound), icon: Send },
    { label: 'Clientes', value: formatCount(data.totals.clients), icon: ShoppingCart },
    {
      label: 'Receita total',
      value: formatPrice(data.totals.revenueCents),
      icon: Wallet,
    },
    {
      label: 'Satisfação média',
      value:
        data.totals.satisfactionAvg !== null
          ? `${formatRating(data.totals.satisfactionAvg)}/5`
          : '—',
      icon: Star,
    },
    {
      label: 'Tempo médio de resposta',
      value: formatDurationMinutes(data.totals.avgResponseMinutes),
      icon: Clock3,
    },
  ];

  const maxTopConversations = Math.max(...data.topContacts.map((c) => c.conversations), 1);

  return (
    <div className="space-y-6">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Relatórios</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Desempenho do seu atendimento nas últimas 12 semanas.
        </p>
      </section>

      <section aria-label="Totais do período" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="flex items-start justify-between gap-3 rounded-2xl border border-border/60 bg-card/60 p-5"
          >
            <div className="min-w-0">
              <p className="text-sm text-muted-foreground">{stat.label}</p>
              <p className="mt-2 truncate text-2xl font-bold tracking-tight">{stat.value}</p>
            </div>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <stat.icon className="size-5" aria-hidden="true" />
            </span>
          </div>
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <section
          aria-label="Conversas por semana"
          className="rounded-2xl border border-border/60 bg-card/60 p-4 lg:col-span-2"
        >
          <h3 className="px-1 text-base font-semibold tracking-tight">Conversas por semana</h3>
          <ConversationChart
            key="weekly"
            data={data.weeks.map((week) => ({
              key: week.key,
              label: week.label,
              count: week.conversations,
            }))}
          />
        </section>

        <section
          aria-label="Contatos mais ativos"
          className="rounded-2xl border border-border/60 bg-card/60 p-5"
        >
          <h3 className="text-base font-semibold tracking-tight">Contatos mais ativos</h3>
          {data.topContacts.length === 0 ? (
            <p className="mt-6 text-center text-sm text-muted-foreground">
              Sem conversas para ranquear ainda.
            </p>
          ) : (
            <ul className="mt-4 space-y-4">
              {data.topContacts.map((contact) => (
                <li key={contact.name}>
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate font-medium">{contact.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {contact.conversations}{' '}
                      {contact.conversations === 1 ? 'conversa' : 'conversas'}
                    </span>
                  </div>
                  <div
                    className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted"
                    role="presentation"
                  >
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{
                        width: `${Math.round((contact.conversations / maxTopConversations) * 100)}%`,
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-6 text-xs text-muted-foreground">
            Relatório baseado nos dados reais do seu atendimento. Exportações em PDF/CSV chegam em
            uma próxima fase.
          </p>
        </section>
      </div>
    </div>
  );
}
