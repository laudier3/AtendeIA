// ─── Aba "Planejamento da IA" (Marketing Autônomo) ─────────────────
// Planos propostos pela IA: o dono aprova o PLANO e depois aprova CADA
// campanha (que vira Campaign SCHEDULED real, no pipeline existente).
// Transparência total: mensagem, público (critérios + tamanho REAL) e
// data/hora sugerida com a evidência de engajamento.

import { Badge } from '@smartatende/ui';
import { CalendarClock, Sparkles, Target, Users } from 'lucide-react';

import {
  CAMPAIGN_PLAN_STATUS_LABELS,
  PLANNED_CAMPAIGN_ERROR_LABELS,
  PLANNED_CAMPAIGN_STATUS_LABELS,
  type CampaignPlanStatusKey,
  type PlannedCampaignStatusKey,
} from '@/components/painel/labels';
import { formatDateTime } from '@/lib/analytics-core';
import { listPlans } from '@/lib/marketing/plan-core';
import {
  PlanDecisionButtons,
  PlannedCampaignDecisionButtons,
  PlanNowButton,
} from './plan-decision-buttons';

const PLAN_STATUS_BADGE: Record<CampaignPlanStatusKey, 'default' | 'outline' | 'secondary'> = {
  PROPOSED: 'default',
  APPROVED: 'outline',
  REJECTED: 'secondary',
  ARCHIVED: 'secondary',
};

const PLANNED_STATUS_BADGE: Record<PlannedCampaignStatusKey, 'default' | 'outline' | 'secondary'> =
  {
    DRAFT: 'default',
    SCHEDULED: 'outline',
    CANCELLED: 'secondary',
  };

export async function PlansSection({ tenantId }: { tenantId: string }) {
  const plans = await listPlans(tenantId);

  return (
    <div className="space-y-6">
      <section aria-label="Planejamento com IA">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <span className="flex size-6 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
                <Sparkles className="size-3.5" aria-hidden="true" />
              </span>
              Planejamento estratégico
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              A IA analisa seu catálogo, público e resultados reais e propõe um calendário de
              campanhas — ou decide não enviar. Nada sai sem a sua aprovação (plano E campanha).
            </p>
          </div>
          <PlanNowButton />
        </div>
      </section>

      {plans.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
          <p className="text-sm font-medium text-foreground">Nenhum plano proposto ainda</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Clique em “Planejar com IA” — com catálogo de serviços e contatos ativos, a IA monta o
            calendário. Sem dados suficientes, ela avisa honestamente o que falta.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {plans.map((plan) => (
            <article key={plan.id} className="rounded-2xl border border-border/60 bg-card/60 p-5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={PLAN_STATUS_BADGE[plan.status]}>
                  {CAMPAIGN_PLAN_STATUS_LABELS[plan.status]}
                </Badge>
                <h3 className="text-sm font-semibold">{plan.title}</h3>
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(plan.createdAt)}
                </span>
              </div>
              <p className="mt-2 text-sm leading-relaxed">{plan.summary}</p>

              {plan.campaigns.length > 0 ? (
                <div className="mt-4 space-y-3">
                  {plan.campaigns.map((campaign) => (
                    <div
                      key={campaign.id}
                      className="rounded-xl border border-border/60 bg-muted/20 p-4"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={PLANNED_STATUS_BADGE[campaign.status]}>
                          {PLANNED_CAMPAIGN_STATUS_LABELS[campaign.status]}
                        </Badge>
                        <h4 className="text-sm font-medium">{campaign.title}</h4>
                        {campaign.offerName ? (
                          <Badge variant="outline">{campaign.offerName}</Badge>
                        ) : null}
                      </div>

                      {campaign.objective ? (
                        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-muted-foreground">
                          <Target className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                          {campaign.objective}
                        </p>
                      ) : null}
                      {campaign.strategy ? (
                        <p className="mt-1 text-xs text-muted-foreground">{campaign.strategy}</p>
                      ) : null}

                      <blockquote className="mt-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-sm leading-relaxed">
                        {campaign.message}
                      </blockquote>

                      {campaign.segmentName ? (
                        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Users className="size-3.5 shrink-0" aria-hidden="true" />
                          {campaign.segmentName} — {campaign.segmentSize}{' '}
                          {campaign.segmentSize === 1 ? 'contato' : 'contatos'} (critérios reais,
                          recalculados na aprovação)
                        </p>
                      ) : null}
                      {campaign.proposedFor ? (
                        <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                          <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />
                          Sugestão de envio: {formatDateTime(campaign.proposedFor)}
                        </p>
                      ) : null}

                      {campaign.statusError && (
                        <p className="mt-2 text-xs font-medium text-destructive">
                          {PLANNED_CAMPAIGN_ERROR_LABELS[campaign.statusError] ??
                            campaign.statusError}
                        </p>
                      )}

                      <div className="mt-3">
                        <PlannedCampaignDecisionButtons
                          plannedId={campaign.id}
                          status={campaign.status}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="mt-4">
                <PlanDecisionButtons planId={plan.id} status={plan.status} />
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
