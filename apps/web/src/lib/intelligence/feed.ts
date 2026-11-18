// ─── Central de Inteligência (Fase 6 — feed) ───────────────────────
// Feed em linguagem natural montado das decisões REAIS (AiDecision) +
// contagens de aprovações pendentes. Read-only e escopado por tenant —
// nenhum número fictício: cada item tem origem no banco.

import { prisma } from '@smartatende/database';

export type FeedItem = {
  id: string;
  agent: string;
  kind: string;
  summary: string;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'EXECUTED' | 'FAILED' | 'EXPIRED';
  /** 'autonomy' | nome do usuário que decidiu | null (aguardando). */
  decidedBy: string | null;
  actor: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  /** Rota de ação (aprovação) — null quando não há ação pendente. */
  link: string | null;
};

const KIND_LINK: Record<string, string> = {
  follow_up_proposed: '/painel/leads?aba=acompanhamentos',
  campaign_plan_proposed: '/painel/campanhas?aba=planejamento',
  campaign_proposed: '/painel/campanhas?aba=planejamento',
};

/** Decisões recentes do tenant em linguagem natural (mais novas primeiro). */
export async function getIntelligenceFeed(tenantId: string, limit = 30): Promise<FeedItem[]> {
  const decisions = await prisma.aiDecision.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    take: Math.min(limit, 50),
    select: {
      id: true,
      agent: true,
      kind: true,
      summary: true,
      status: true,
      actor: true,
      decidedBy: { select: { name: true } },
      createdAt: true,
      decidedAt: true,
    },
  });
  return decisions.map((decision) => ({
    id: decision.id,
    agent: decision.agent,
    kind: decision.kind,
    summary: decision.summary,
    status: decision.status,
    decidedBy: decision.decidedBy?.name ?? null,
    actor: decision.actor,
    createdAt: decision.createdAt,
    decidedAt: decision.decidedAt,
    link:
      decision.status === 'PROPOSED'
        ? (KIND_LINK[decision.kind] ?? '/painel/leads?aba=acompanhamentos')
        : null,
  }));
}

export type PendingApprovals = {
  followUps: number;
  plans: number;
  plannedCampaigns: number;
};

/** Contagens REAIS do que aguarda decisão do dono. */
export async function getPendingApprovals(tenantId: string): Promise<PendingApprovals> {
  const [followUps, plans, plannedCampaigns] = await Promise.all([
    prisma.followUp.count({ where: { tenantId, status: 'DRAFT' } }),
    prisma.campaignPlan.count({ where: { tenantId, status: 'PROPOSED' } }),
    prisma.plannedCampaign.count({ where: { tenantId, status: 'DRAFT' } }),
  ]);
  return { followUps, plans, plannedCampaigns };
}

export type IntelligenceSummary = {
  pendingFollowUps: number;
  pendingPlans: number;
  pendingCampaigns: number;
  /** Decisões da IA nos últimos 7 dias (qualquer status). */
  decisionsLast7d: number;
  /** Decisões EXECUTADAS nos últimos 7 dias. */
  executedLast7d: number;
  /** Follow-ups enviados nos últimos 7 dias. */
  followUpsSent7d: number;
  /** Campanhas (qualquer origem) agendadas/sent nos últimos 7 dias. */
  campaignsLast7d: number;
};

/** Resumo real da atividade da IA para o painel. */
export async function getIntelligenceSummary(tenantId: string): Promise<IntelligenceSummary> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [pending, decisions, executed, followUpsSent, campaigns] = await Promise.all([
    getPendingApprovals(tenantId),
    prisma.aiDecision.count({ where: { tenantId, createdAt: { gte: since } } }),
    prisma.aiDecision.count({ where: { tenantId, status: 'EXECUTED', decidedAt: { gte: since } } }),
    prisma.followUp.count({
      where: { tenantId, status: { in: ['SENT', 'REPLIED'] }, sentAt: { gte: since } },
    }),
    prisma.campaign.count({ where: { tenantId, createdAt: { gte: since } } }),
  ]);
  return {
    pendingFollowUps: pending.followUps,
    pendingPlans: pending.plans,
    pendingCampaigns: pending.plannedCampaigns,
    decisionsLast7d: decisions,
    executedLast7d: executed,
    followUpsSent7d: followUpsSent,
    campaignsLast7d: campaigns,
  };
}
