// ─── Teaser da Central de Inteligência no painel (server) ──────────
// Compacto: pendências reais + últimas decisões da IA + atalho. O feed
// completo vive em /painel/inteligencia.

import Link from 'next/link';
import { Badge, Button } from '@smartatende/ui';
import { Bot, BrainCircuit, Clock3 } from 'lucide-react';

import { formatRelativeTime } from '@/lib/analytics-core';
import { getIntelligenceFeed, getPendingApprovals } from '@/lib/intelligence/feed';

const STATUS_LABELS: Record<string, string> = {
  PROPOSED: 'Aguardando aprovação',
  APPROVED: 'Aprovado',
  EXECUTED: 'Concluído',
  REJECTED: 'Rejeitado',
  FAILED: 'Falhou',
  EXPIRED: 'Expirado',
};

export async function IntelligenceTeaser({ tenantId }: { tenantId: string }) {
  const [pending, feed] = await Promise.all([
    getPendingApprovals(tenantId),
    getIntelligenceFeed(tenantId, 3),
  ]);
  const pendingCount = pending.followUps + pending.plans + pending.plannedCampaigns;

  return (
    <section
      aria-label="Central de Inteligência"
      className="rounded-2xl border border-border/60 bg-card/60 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
            <BrainCircuit className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-sm font-semibold">Central de Inteligência</h3>
            <p className="text-xs text-muted-foreground">
              {pendingCount > 0
                ? `${pendingCount} ${pendingCount === 1 ? 'decisão aguarda' : 'decisões aguardam'} a sua aprovação.`
                : 'Nenhuma decisão pendente — a IA segue trabalhando.'}
            </p>
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          render={<Link href="/painel/inteligencia">Abrir Central</Link>}
        />
      </div>

      {feed.length > 0 ? (
        <div className="mt-3 space-y-2">
          {feed.map((item) => (
            <div
              key={item.id}
              className="flex items-start gap-2 rounded-lg border border-border/50 bg-muted/20 px-3 py-2"
            >
              {item.actor === 'autonomy' ? (
                <Bot className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
              ) : (
                <Clock3
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="line-clamp-1 text-xs font-medium">{item.summary}</p>
                <p className="text-xs text-muted-foreground">
                  {STATUS_LABELS[item.status] ?? item.status} · {formatRelativeTime(item.createdAt)}
                </p>
              </div>
              {item.status === 'PROPOSED' ? <Badge variant="default">decidir</Badge> : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-3 rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          Conforme os clientes conversam no WhatsApp, a IA qualifica contatos, propõe
          acompanhamentos e planos — tudo aparece aqui.
        </p>
      )}
    </section>
  );
}
