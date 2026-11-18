// ─── Ciclo de vida de planos e campanhas planejadas ─────────────────
// Aprovar o plano NÃO envia nada: cada campanha planejada segue DRAFT até
// aprovação individual. Aprovar a campanha materializa destinatários do
// segmento (recálculo fresco), valida opt-out/telefone/cota e cria a
// Campaign SCHEDULED REAL — o envio passa pelo pipeline existente
// (campaign-core: claim, janela 24h, template, pacing, sweep).
// Worker-safe (sem server-only/next/*) para os testes; as actions de UI
// ficam em app/actions/marketing.ts.

import { prisma } from '@smartatende/database';

import { tenantHasActiveSubscription } from '@/lib/subscription-core';
import { isWhatsAppOptedOut, normalizePhoneDigits } from '@/lib/whatsapp/marketing-opt-out';
import { getMonthlyQuota } from '@/lib/whatsapp/campaigns-server';
import { scheduleCampaignJob } from '@/lib/whatsapp/campaign-queue';
import { checkCampaignRateLimit } from '@/lib/rate-limit-service';
import { computeSegment, listSegmentMemberContactIds } from './criteria';
import { proposeSendTime } from './scheduling';
import {
  getEffectiveAutonomy,
  nextAllowedSlot,
  remainingAutoBudget,
} from '@/lib/autonomy/autonomy';

const VALID_WA_ID = /^[1-9]\d{7,14}$/;
export const PLAN_CAMPAIGN_MAX_RECIPIENTS = 500;

export type PlanListItem = {
  id: string;
  title: string;
  summary: string;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'ARCHIVED';
  periodStart: Date;
  periodEnd: Date;
  createdAt: Date;
  campaigns: Array<{
    id: string;
    title: string;
    message: string;
    objective: string;
    strategy: string;
    status: 'DRAFT' | 'SCHEDULED' | 'CANCELLED';
    statusError: string | null;
    proposedFor: Date | null;
    segmentName: string | null;
    segmentSize: number;
    offerName: string | null;
    campaignId: string | null;
  }>;
};

/** Planos do tenant (propostos primeiro), com campanhas e segmentos. */
export async function listPlans(tenantId: string): Promise<PlanListItem[]> {
  const plans = await prisma.campaignPlan.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: {
      id: true,
      title: true,
      summary: true,
      status: true,
      periodStart: true,
      periodEnd: true,
      createdAt: true,
      campaigns: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          title: true,
          message: true,
          objective: true,
          strategy: true,
          status: true,
          statusError: true,
          proposedFor: true,
          campaignId: true,
          segment: { select: { name: true, size: true } },
          offerService: { select: { name: true } },
        },
      },
    },
  });
  return plans.map((plan) => ({
    id: plan.id,
    title: plan.title,
    summary: plan.summary,
    status: plan.status,
    periodStart: plan.periodStart,
    periodEnd: plan.periodEnd,
    createdAt: plan.createdAt,
    campaigns: plan.campaigns.map((campaign) => ({
      id: campaign.id,
      title: campaign.title,
      message: campaign.message,
      objective: campaign.objective,
      strategy: campaign.strategy,
      status: campaign.status,
      statusError: campaign.statusError,
      proposedFor: campaign.proposedFor,
      segmentName: campaign.segment?.name ?? null,
      segmentSize: campaign.segment?.size ?? 0,
      offerName: campaign.offerService?.name ?? null,
      campaignId: campaign.campaignId,
    })),
  }));
}

/**
 * Aprova o plano. No nível SEMI+ (com autoSchedule), a aprovação da
 * ESTRATÉGIA agenda as campanhas automaticamente — dentro da janela de
 * horário permitida e do teto diário (o que não couber fica DRAFT com
 * motivo honesto). ASSISTED mantém a aprovação individual.
 */
export async function approvePlan(
  tenantId: string,
  planId: string,
  userId: string | null,
  opts: { actor?: 'autonomy'; autoSchedule?: boolean } = {},
): Promise<{ ok: boolean; reason?: string; scheduled?: number }> {
  const plan = await prisma.campaignPlan.findFirst({
    where: { id: planId, tenantId },
    select: { id: true, status: true },
  });
  if (!plan) return { ok: false, reason: 'Plano não encontrado.' };
  if (plan.status !== 'PROPOSED')
    return { ok: false, reason: 'Este plano não está aguardando decisão.' };

  const actor = opts.actor ?? null;
  await prisma.$transaction([
    prisma.campaignPlan.update({
      where: { id: plan.id },
      data: { status: 'APPROVED', decidedById: actor ? null : userId, decidedAt: new Date() },
    }),
    prisma.aiDecision.updateMany({
      where: { tenantId, kind: 'campaign_plan_proposed', status: 'PROPOSED' },
      data: {
        status: 'APPROVED',
        decidedById: actor ? null : userId,
        decidedAt: new Date(),
        ...(actor ? { actor } : {}),
      },
    }),
  ]);

  if (!opts.autoSchedule) return { ok: true };

  // SEMI/AUTONOMOUS: agenda as campanhas DRAFT do plano dentro dos limites.
  const drafts = await prisma.plannedCampaign.findMany({
    where: { planId: plan.id, status: 'DRAFT' },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  const autonomy = await getEffectiveAutonomy(tenantId);
  let budget = await remainingAutoBudget(tenantId);
  let scheduled = 0;
  const errors: string[] = [];
  for (const draft of drafts) {
    if (budget <= 0) {
      errors.push('TETO_DIARIO');
      await prisma.plannedCampaign.update({
        where: { id: draft.id },
        data: { statusError: 'TETO_DIARIO' },
      });
      continue;
    }
    const result = await approvePlannedCampaign(tenantId, draft.id, userId, new Date(), {
      actor: actor ?? 'autonomy',
      allowedHours: autonomy.allowedHours,
    });
    if (result.ok) {
      budget -= 1;
      scheduled++;
    } else {
      errors.push(result.reason);
    }
  }
  return {
    ok: true,
    scheduled,
    ...(errors.length > 0 ? { reason: errors.join(' | ') } : {}),
  };
}

/** Rejeita o plano (campanhas DRAFT viram CANCELLED — nada é enviado). */
export async function rejectPlan(
  tenantId: string,
  planId: string,
  userId: string,
): Promise<{ ok: boolean; reason?: string }> {
  const plan = await prisma.campaignPlan.findFirst({
    where: { id: planId, tenantId },
    select: { id: true, status: true },
  });
  if (!plan) return { ok: false, reason: 'Plano não encontrado.' };
  if (plan.status !== 'PROPOSED')
    return { ok: false, reason: 'Este plano não está aguardando decisão.' };

  await prisma.$transaction([
    prisma.campaignPlan.update({
      where: { id: plan.id },
      data: {
        status: 'REJECTED',
        decidedById: userId,
        decidedAt: new Date(),
        rejectReason: 'rejeitado pelo usuário',
      },
    }),
    prisma.plannedCampaign.updateMany({
      where: { planId: plan.id, status: 'DRAFT' },
      data: { status: 'CANCELLED' },
    }),
    prisma.aiDecision.updateMany({
      where: { tenantId, kind: 'campaign_plan_proposed', status: 'PROPOSED' },
      data: {
        status: 'REJECTED',
        decidedById: userId,
        decidedAt: new Date(),
        rejectReason: 'rejeitado pelo usuário',
      },
    }),
  ]);
  return { ok: true };
}

export type ApprovePlannedResult =
  | { ok: true; campaignId: string; recipients: number; message: string }
  | { ok: false; reason: string };

/**
 * Aprova UMA campanha planejada: recálcula o segmento, valida telefones e
 * opt-out, materializa destinatários com consentedAt = aprovação explícita
 * do dono sobre o público listado (mesmo contrato LGPD do fluxo manual) e
 * cria a Campaign SCHEDULED real — o envio é do pipeline existente.
 * Com actor 'autonomy', a data/hora é presa à janela de horário permitida
 * pela configuração de autonomia.
 */
export async function approvePlannedCampaign(
  tenantId: string,
  plannedId: string,
  userId: string | null,
  now: Date = new Date(),
  opts: {
    actor?: 'autonomy';
    allowedHours?: { start: number; end: number; weekdays: number[] };
  } = {},
): Promise<ApprovePlannedResult> {
  const actor = opts.actor ?? null;
  const planned = await prisma.plannedCampaign.findFirst({
    where: { id: plannedId, tenantId },
    select: {
      id: true,
      status: true,
      title: true,
      message: true,
      segmentId: true,
      proposedFor: true,
      objective: true,
      strategy: true,
      plan: { select: { status: true } },
    },
  });
  if (!planned) return { ok: false, reason: 'Campanha planejada não encontrada.' };
  if (planned.status !== 'DRAFT')
    return { ok: false, reason: 'Esta campanha não está aguardando aprovação.' };
  if (planned.plan.status !== 'APPROVED') {
    return { ok: false, reason: 'Aprove o plano primeiro para liberar as campanhas.' };
  }

  if (!(await tenantHasActiveSubscription(tenantId))) {
    return { ok: false, reason: 'Sua assinatura está inativa.' };
  }

  // Mesmas cotas do fluxo manual: mensal do plano + 5/h por tenant.
  const quota = await getMonthlyQuota(tenantId);
  if (quota.used >= quota.limit) {
    return { ok: false, reason: `Cota mensal esgotada (${quota.used}/${quota.limit}).` };
  }
  await checkCampaignRateLimit(tenantId);

  // Público: recálculo FRESCO do segmento (nunca lista velha).
  let contactIds: string[] = [];
  if (planned.segmentId) {
    await computeSegment(tenantId, planned.segmentId);
    contactIds = await listSegmentMemberContactIds(tenantId, planned.segmentId);
  }
  if (contactIds.length === 0) {
    await prisma.plannedCampaign.update({
      where: { id: planned.id },
      data: { statusError: 'SEGMENTO_VAZIO' },
    });
    return { ok: false, reason: 'O segmento está vazio — ninguém atende aos critérios agora.' };
  }

  // Telefones válidos + opt-out re-checado na hora H (como no pipeline).
  const contacts = await prisma.contact.findMany({
    where: { tenantId, id: { in: contactIds } },
    select: { id: true, phone: true },
  });
  const recipients: Array<{ contactId: string; phone: string }> = [];
  for (const contact of contacts) {
    const to = contact.phone ? normalizePhoneDigits(contact.phone) : null;
    if (!to || !VALID_WA_ID.test(to)) continue;
    if (await isWhatsAppOptedOut(tenantId, to)) continue;
    recipients.push({ contactId: contact.id, phone: to });
    if (recipients.length >= PLAN_CAMPAIGN_MAX_RECIPIENTS) break;
  }
  if (recipients.length === 0) {
    await prisma.plannedCampaign.update({
      where: { id: planned.id },
      data: { statusError: 'SEM_DESTINATARIOS_VALIDOS' },
    });
    return {
      ok: false,
      reason: 'Nenhum destinatário válido: telefones sem DDI ou todos pediram opt-out.',
    };
  }

  // Data/hora: proposta validada (+5min..+30d) — inválida cai no padrão.
  // Execução automática fica PRESA à janela de horário permitida.
  let scheduledAt = planned.proposedFor ?? null;
  if (!scheduledAt || scheduledAt.getTime() - now.getTime() < 5 * 60 * 1000) {
    scheduledAt = (await proposeSendTime(tenantId, { now })).proposedFor;
  }
  if (actor === 'autonomy' && opts.allowedHours) {
    scheduledAt = nextAllowedSlot(
      scheduledAt.getTime() - now.getTime() < 5 * 60 * 1000 ? now : scheduledAt,
      opts.allowedHours,
    );
  }

  const decision = await prisma.aiDecision.create({
    data: {
      tenantId,
      agent: 'MARKETING',
      kind: 'campaign_proposed',
      summary: `Campanha "${planned.title.slice(0, 80)}" aprovada e agendada para ${recipients.length} destinatário(s).`,
      status: 'APPROVED',
      decidedById: actor ? null : userId,
      decidedAt: now,
      actor,
    },
  });

  const campaign = await prisma.campaign.create({
    data: {
      tenantId,
      channel: 'WHATSAPP',
      content: planned.message.slice(0, 900),
      status: 'SCHEDULED',
      scheduledAt,
      objective: planned.objective,
      strategy: planned.strategy,
      segmentId: planned.segmentId,
      aiGeneratedAt: new Date(),
      aiDecisionId: decision.id,
      sentBy: userId,
      recipients: {
        create: recipients.map((recipient) => ({
          contactId: recipient.contactId,
          phone: recipient.phone,
          // Aprovação explícita do dono sobre o público LISTADO = o ato de
          // consentimento (mesmo contrato do fluxo manual de campanhas).
          consentedAt: now,
        })),
      },
    },
  });

  await prisma.$transaction([
    prisma.plannedCampaign.update({
      where: { id: planned.id },
      data: {
        status: 'SCHEDULED',
        campaignId: campaign.id,
        decidedById: userId,
        decidedAt: now,
        statusError: null,
      },
    }),
    prisma.aiDecision.update({ where: { id: decision.id }, data: { status: 'EXECUTED' } }),
  ]);

  // Delayed job + sweep de segurança (mesmo caminho do agendamento manual).
  await scheduleCampaignJob(campaign.id, scheduledAt);

  return {
    ok: true,
    campaignId: campaign.id,
    recipients: recipients.length,
    message: `Campanha agendada para ${recipients.length} destinatário(s).`,
  };
}

/** Cancela uma campanha DRAFT do plano (nunca SCHEDULED — use o fluxo normal). */
export async function cancelPlannedCampaign(
  tenantId: string,
  plannedId: string,
  userId: string,
): Promise<{ ok: boolean; reason?: string }> {
  const planned = await prisma.plannedCampaign.findFirst({
    where: { id: plannedId, tenantId },
    select: { id: true, status: true },
  });
  if (!planned) return { ok: false, reason: 'Campanha planejada não encontrada.' };
  if (planned.status !== 'DRAFT')
    return { ok: false, reason: 'Esta campanha não pode mais ser cancelada.' };

  await prisma.plannedCampaign.update({
    where: { id: planned.id },
    data: { status: 'CANCELLED', decidedById: userId, decidedAt: new Date() },
  });
  return { ok: true };
}

/** Segmentos do tenant (AI + manuais) com tamanho do último recálculo. */
export async function listSegments(tenantId: string) {
  return prisma.audienceSegment.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      name: true,
      description: true,
      criteria: true,
      origin: true,
      size: true,
      lastComputedAt: true,
      createdAt: true,
    },
  });
}

/** Recalcula um segmento (ação do painel). */
export async function recomputeSegment(tenantId: string, segmentId: string): Promise<number> {
  return computeSegment(tenantId, segmentId);
}
