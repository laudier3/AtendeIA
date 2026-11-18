// ─── Aba "Segmentos" (Marketing Autônomo) ──────────────────────────
// Segmentos comportamentais com critérios transparentes e tamanho REAL
// (último recálculo — botão recalcula na hora). Segmentos AI vêm dos
// planos propostos; o envio sempre re-valida opt-out/janela no pipeline.

import { Badge } from '@smartatende/ui';
import { Bot, Users } from 'lucide-react';

import { describeSegmentRule, parseSegmentCriteria } from '@/lib/marketing/criteria';
import { listSegments } from '@/lib/marketing/plan-core';
import { formatDateTime } from '@/lib/analytics-core';
import { RecomputeSegmentButton } from './recompute-segment-button';

export async function SegmentsSection({ tenantId }: { tenantId: string }) {
  const segments = await listSegments(tenantId);

  if (segments.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
        <p className="text-sm font-medium text-foreground">Nenhum segmento ainda</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Os segmentos nascem dos planos propostos pela IA (aba Planejamento) — critérios
          comportamentais sobre dados reais: quem pediu orçamento, quem está inativo, clientes
          recorrentes e mais.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {segments.map((segment) => {
        const criteria = parseSegmentCriteria(segment.criteria);
        return (
          <article key={segment.id} className="rounded-2xl border border-border/60 bg-card/60 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">{segment.name}</h3>
              {segment.origin === 'AI' ? (
                <Badge variant="outline">
                  <Bot data-icon="inline-start" className="size-3" aria-hidden="true" />
                  proposto pela IA
                </Badge>
              ) : (
                <Badge variant="secondary">manual</Badge>
              )}
            </div>
            {segment.description ? (
              <p className="mt-1 text-xs text-muted-foreground">{segment.description}</p>
            ) : null}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(criteria?.rules ?? []).map((rule, index) => (
                <Badge key={index} variant="secondary">
                  {describeSegmentRule(rule)}
                </Badge>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Users className="size-3.5" aria-hidden="true" />
                {segment.size} {segment.size === 1 ? 'contato' : 'contatos'}
                {segment.lastComputedAt
                  ? ` · recalculado em ${formatDateTime(segment.lastComputedAt)}`
                  : ''}
              </span>
              <RecomputeSegmentButton segmentId={segment.id} />
            </div>
          </article>
        );
      })}
    </div>
  );
}
