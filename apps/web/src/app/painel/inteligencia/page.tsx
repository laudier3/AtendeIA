// ─── Central de Inteligência (Fase 6) ──────────────────────────────
// Tudo o que a IA identificou, recomenda, executou e aguarda aprovação —
// em linguagem natural, direto das decisões REAIS do banco. Feed honesto:
// vazio = a IA ainda não agiu; pendências = decisões suas.

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Button } from '@smartatende/ui';
import { Bot, CheckCheck, Clock3, Sparkles, UserRound } from 'lucide-react';

import { requireTenantSession } from '@/lib/analytics';
import { formatDateTime, formatRelativeTime } from '@/lib/analytics-core';
import {
  getIntelligenceFeed,
  getIntelligenceSummary,
  type FeedItem,
} from '@/lib/intelligence/feed';

export const metadata: Metadata = { title: 'Central de Inteligência' };
export const dynamic = 'force-dynamic';

const STATUS_BADGE: Record<FeedItem['status'], 'default' | 'outline' | 'secondary'> = {
  PROPOSED: 'default',
  APPROVED: 'outline',
  EXECUTED: 'secondary',
  REJECTED: 'secondary',
  FAILED: 'default',
  EXPIRED: 'secondary',
};

const STATUS_LABELS: Record<FeedItem['status'], string> = {
  PROPOSED: 'Aguardando sua aprovação',
  APPROVED: 'Aprovado',
  EXECUTED: 'Concluído',
  REJECTED: 'Rejeitado',
  FAILED: 'Falhou',
  EXPIRED: 'Expirado',
};

function AgentBadge({ agent }: { agent: string }) {
  const isMarketing = agent === 'MARKETING';
  return (
    <Badge variant="outline">
      <Bot className="size-3" data-icon="inline-start" aria-hidden="true" />
      {isMarketing ? 'Marketing Autônomo' : 'Inteligência Comercial'}
    </Badge>
  );
}

export default async function CentralPage() {
  const user = await requireTenantSession();
  const [feed, summary] = await Promise.all([
    getIntelligenceFeed(user.tenant.id),
    getIntelligenceSummary(user.tenant.id),
  ]);

  const pending = summary.pendingFollowUps + summary.pendingPlans + summary.pendingCampaigns;

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="flex items-center gap-2 text-2xl font-bold tracking-tight sm:text-3xl">
          <Sparkles className="size-6 text-primary" aria-hidden="true" />
          Central de Inteligência
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          O que a IA identificou, recomenda, executou e o que espera a sua decisão — direto das
          decisões reais da {user.tenant.name}.
        </p>
      </section>

      {/* Resumo real da atividade */}
      <section
        aria-label="Resumo da atividade"
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        <div className="rounded-xl border border-border/60 bg-card/60 p-4">
          <p className="text-xs text-muted-foreground">Decisões da IA (7 dias)</p>
          <p className="mt-1 text-xl font-bold tracking-tight">{summary.decisionsLast7d}</p>
          <p className="text-xs text-muted-foreground">{summary.executedLast7d} executadas</p>
        </div>
        <div className="rounded-xl border border-border/60 bg-card/60 p-4">
          <p className="text-xs text-muted-foreground">Aguardando sua aprovação</p>
          <p className="mt-1 text-xl font-bold tracking-tight">{pending}</p>
          <p className="text-xs text-muted-foreground">
            {summary.pendingFollowUps} acompanhamento(s) · {summary.pendingPlans} plano(s) ·{' '}
            {summary.pendingCampaigns} campanha(s)
          </p>
        </div>
        <div className="rounded-xl border border-border/60 bg-card/60 p-4">
          <p className="text-xs text-muted-foreground">Acompanhamentos enviados (7 dias)</p>
          <p className="mt-1 text-xl font-bold tracking-tight">{summary.followUpsSent7d}</p>
        </div>
        <div className="rounded-xl border border-border/60 bg-card/60 p-4">
          <p className="text-xs text-muted-foreground">Campanhas criadas (7 dias)</p>
          <p className="mt-1 text-xl font-bold tracking-tight">{summary.campaignsLast7d}</p>
        </div>
      </section>

      {/* Pendências com atalhos de ação */}
      {pending > 0 ? (
        <section aria-label="Ações pendentes" className="flex flex-wrap gap-2">
          {summary.pendingFollowUps > 0 ? (
            <Button
              variant="outline"
              size="sm"
              render={
                <Link href="/painel/leads?aba=acompanhamentos">
                  <Clock3 data-icon="inline-start" aria-hidden="true" />
                  Aprovar {summary.pendingFollowUps}{' '}
                  {summary.pendingFollowUps === 1 ? 'acompanhamento' : 'acompanhamentos'}
                </Link>
              }
            />
          ) : null}
          {summary.pendingPlans > 0 || summary.pendingCampaigns > 0 ? (
            <Button
              variant="outline"
              size="sm"
              render={
                <Link href="/painel/campanhas?aba=planejamento">
                  <CheckCheck data-icon="inline-start" aria-hidden="true" />
                  Revisar planejamento ({summary.pendingPlans + summary.pendingCampaigns})
                </Link>
              }
            />
          ) : null}
        </section>
      ) : null}

      {/* Feed de decisões em linguagem natural */}
      <section aria-label="Histórico de decisões da IA" className="space-y-3">
        <h3 className="text-sm font-semibold">Histórico de decisões</h3>
        {feed.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-card/40 px-4 py-12 text-center">
            <p className="text-sm font-medium text-foreground">A IA ainda não registrou decisões</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Conforme os contatos conversam no WhatsApp, a IA qualifica, propõe acompanhamentos e
              planos de campanha — tudo aparece aqui com o que precisa da sua aprovação.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {feed.map((item) => (
              <article
                key={item.id}
                className="flex flex-wrap items-start gap-3 rounded-xl border border-border/60 bg-card/60 px-4 py-3"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
                  {item.actor === 'autonomy' ? (
                    <Bot className="size-4" aria-hidden="true" />
                  ) : item.decidedBy ? (
                    <UserRound className="size-4" aria-hidden="true" />
                  ) : (
                    <Clock3 className="size-4" aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <AgentBadge agent={item.agent} />
                    <Badge variant={STATUS_BADGE[item.status]}>{STATUS_LABELS[item.status]}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {formatRelativeTime(item.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm leading-relaxed">{item.summary}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {item.decidedBy
                      ? `decidido por ${item.decidedBy}${item.decidedAt ? ` em ${formatDateTime(item.decidedAt)}` : ''}`
                      : item.actor === 'autonomy'
                        ? 'executado automaticamente pela IA dentro dos limites configurados'
                        : 'aguardando decisão'}
                  </p>
                </div>
                {item.link ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    render={<Link href={item.link}>Decidir</Link>}
                  />
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
