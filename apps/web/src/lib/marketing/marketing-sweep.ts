// ─── Sweep do Marketing Autônomo (worker-safe) ─────────────────────
// O sweep recorrente (30 min) enfileira o planejador DIÁRIO por tenant
// elegível (assinatura ativa + conhecimento mínimo + sem plano recente).
// O plano em si roda no job `marketing` (falha de um tenant não derruba
// o sweep; jobId por tenant/dia = idempotente).

import { prisma } from '@smartatende/database';

import { hasMarketingKnowledge } from './knowledge';
import { PLAN_LIMITS } from './planner';
import { enqueueMarketingPlanJob } from './marketing-queue';

const MAX_TENANTS_PER_SWEEP = 100;

/** Tenants elegíveis para o planejador diário. */
export async function listPlannerEligibleTenants(now: Date = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - PLAN_LIMITS.minDaysBetweenPlans * 24 * 60 * 60 * 1000);
  const tenants = await prisma.tenant.findMany({
    where: {
      subscription: { some: { status: { in: ['ACTIVE', 'PAST_DUE', 'TRIALING'] } } },
      services: { some: { active: true } },
      conversations: { some: { deletedAt: null, messages: { some: {} } } },
      campaignPlans: {
        none: { status: { in: ['PROPOSED', 'APPROVED'] }, createdAt: { gt: cutoff } },
      },
    },
    select: { id: true },
    take: MAX_TENANTS_PER_SWEEP,
  });
  return tenants.map((tenant) => tenant.id);
}

/** Enfileira o planejador diário dos tenants elegíveis. Nunca lança. */
export async function runMarketingSweep(now: Date = new Date()): Promise<{ enqueued: number }> {
  const date = now.toISOString().slice(0, 10);
  const tenants = await listPlannerEligibleTenants(now);
  let enqueued = 0;
  for (const tenantId of tenants) {
    try {
      if (!(await hasMarketingKnowledge(tenantId))) continue;
      if (await enqueueMarketingPlanJob(tenantId, date)) enqueued++;
    } catch (error) {
      console.warn('[marketing] falha ao enfileirar planejador:', error);
    }
  }
  return { enqueued };
}

/** Job por tenant: roda a proposta de plano (o próprio planner gateia).
 * Nível AUTONOMOUS: o motor aprova o plano e agenda as campanhas dentro
 * dos limites (horário permitido + teto diário) — ASSISTED/SEMI deixam
 * tudo PROPOSED/DRAFT para o dono decidir. */
export async function runTenantPlanner(
  tenantId: string,
): Promise<{ planned: boolean; campaignCount: number; autoScheduled?: number }> {
  const { proposeCampaignPlan } = await import('./planner');
  const result = await proposeCampaignPlan(tenantId);
  if (!result.ok) return { planned: false, campaignCount: 0 };
  if (result.campaignCount === 0) return { planned: true, campaignCount: 0 };

  const { canAutoExecute } = await import('@/lib/autonomy/autonomy');
  const auto = await canAutoExecute(tenantId, { level: 'AUTONOMOUS' });
  if (!auto.ok) return { planned: true, campaignCount: result.campaignCount };

  const { approvePlan } = await import('./plan-core');
  const approval = await approvePlan(tenantId, result.planId, null, {
    actor: 'autonomy',
    autoSchedule: true,
  });
  return {
    planned: true,
    campaignCount: result.campaignCount,
    ...(approval.scheduled !== undefined ? { autoScheduled: approval.scheduled } : {}),
  };
}
