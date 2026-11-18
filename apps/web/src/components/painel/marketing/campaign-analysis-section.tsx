// ─── Análise da IA no relatório da campanha (server) ───────────────
// Indicadores REAIS + atribuição conservadora (agendamento/pagamento
// vinculado ao contato até 7 dias após o envio) + recomendações por LLM
// sob demanda. Nunca afirma venda sem evidência.

import { CheckCircle2, Sparkles } from 'lucide-react';

import { analyzeCampaignResults } from '@/lib/marketing/optimization';
import { formatPrice } from '@/lib/format';
import { AnalyzeCampaignButton } from './analyze-campaign-button';

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-border/60 bg-card/60 px-4 py-3 text-center">
      <span className="block text-xl font-bold tracking-tight">{value}</span>
      <span className="block text-xs text-muted-foreground">{label}</span>
    </div>
  );
}

export async function CampaignAnalysisSection({
  tenantId,
  campaignId,
}: {
  tenantId: string;
  campaignId: string;
}) {
  const analysis = await analyzeCampaignResults(tenantId, campaignId);
  if (!analysis) return null;
  if (
    analysis.recipients.sent === 0 &&
    analysis.recipients.failed === 0 &&
    analysis.recipients.optedOut === 0
  ) {
    return (
      <section
        aria-label="Análise da IA"
        className="rounded-2xl border border-dashed border-border bg-card/40 px-4 py-8 text-center"
      >
        <p className="text-xs text-muted-foreground">
          A análise da IA aparece depois que a campanha for enviada (ou tiver falhas) — com números
          reais de entrega, respostas e atribuição.
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Análise da IA" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Sparkles className="size-4 text-primary" aria-hidden="true" />
          Análise da IA
        </h3>
        <AnalyzeCampaignButton campaignId={campaignId} />
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Metric label="Entregues" value={analysis.recipients.delivered} />
        <Metric label="Lidas" value={analysis.recipients.read} />
        <Metric label="Respostas (24h)" value={analysis.replies24h} />
        <Metric label="Descadastros" value={analysis.optOuts} />
      </div>

      <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
        <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <CheckCircle2 className="size-3.5" aria-hidden="true" />
          Atribuição conservadora (7 dias após o envio)
        </h4>
        <p className="mt-1 text-sm">
          {analysis.attributedAppointments} agendamento(s) confirmado(s) ·{' '}
          {analysis.attributedSales} venda(s) vinculada(s) ·{' '}
          {formatPrice(analysis.attributedRevenueCents)} em receita atribuída — só contamos
          evidências ligadas a contatos que receberam a campanha.
        </p>
      </div>
    </section>
  );
}
