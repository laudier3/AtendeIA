'use server';

// ─── Server Actions do Marketing Autônomo (nov/2026) ───────────────
// Tenant SEMPRE da sessão (anti-IDOR). O planejador e as recomendações
// têm rate limit por usuário (custo de LLM); todas as mutações auditam.

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';

import { getCurrentUser } from '@/lib/auth';
import { proposeCampaignPlan } from '@/lib/marketing/planner';
import {
  approvePlan,
  approvePlannedCampaign,
  cancelPlannedCampaign,
  recomputeSegment,
  rejectPlan,
} from '@/lib/marketing/plan-core';
import { generateCampaignRecommendations } from '@/lib/marketing/optimization';
import { enforceFixedWindowRateLimit } from '@/lib/rate-limit-service';
import { getEffectiveAutonomy } from '@/lib/autonomy/autonomy';

export type MarketingFormState = {
  errors?: Record<string, string[]>;
  message?: string;
  ok?: boolean;
  recommendations?: string[];
  nextSteps?: string[];
};

const GENERIC_ERROR = 'Não foi possível concluir. Tente novamente em instantes.';
const SESSION_EXPIRED = 'Sessão expirada. Entre novamente.';

const UUID_RE = /^[0-9a-f-]{36}$/i;

/** Pede UM plano de campanhas à IA agora (rate limit: custo de LLM). */
export async function planNowAction(
  _prevState: MarketingFormState,
  _formData: FormData,
): Promise<MarketingFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  try {
    await enforceFixedWindowRateLimit(`marketing:plan:${user.id}`, 3, 60 * 60);
  } catch {
    return {
      message: 'Limite de planejamentos atingido — aguarde alguns minutos e tente de novo.',
    };
  }

  const result = await proposeCampaignPlan(user.tenant.id);
  if (!result.ok) return { message: result.reason };

  await prisma.auditLog.create({
    data: {
      action: 'marketing.plan_proposed',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { planId: result.planId, campaignCount: result.campaignCount },
    },
  });
  revalidatePath('/painel/campanhas');
  return {
    ok: true,
    message:
      result.campaignCount > 0
        ? `Plano proposto com ${result.campaignCount} campanha(s) — revise e aprove.`
        : 'A IA decidiu não enviar campanhas agora — veja o motivo no histórico.',
  };
}

async function resolveOwnedPlan(
  tenantId: string,
  raw: FormDataEntryValue | null,
): Promise<{ ok: true; planId: string } | { ok: false; message: string }> {
  if (typeof raw !== 'string' || !UUID_RE.test(raw))
    return { ok: false, message: 'Plano inválido.' };
  const plan = await prisma.campaignPlan.findFirst({
    where: { id: raw, tenantId },
    select: { id: true },
  });
  if (!plan) return { ok: false, message: 'Plano não encontrado.' };
  return { ok: true, planId: plan.id };
}

export async function approvePlanAction(
  _prevState: MarketingFormState,
  formData: FormData,
): Promise<MarketingFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedPlan(user.tenant.id, formData.get('planId'));
  if (!resolved.ok) return { message: resolved.message };

  // SEMI+ habilitado: aprovar a ESTRATÉGIA agenda as campanhas dentro dos
  // limites (horário permitido + teto diário). ASSISTED: aprovação
  // individual de cada campanha (como sempre).
  const autonomy = await getEffectiveAutonomy(user.tenant.id);
  const autoSchedule = autonomy.enabled && autonomy.level !== 'ASSISTED';
  const result = await approvePlan(user.tenant.id, resolved.planId, user.id, {
    autoSchedule,
  });
  if (!result.ok) return { message: result.reason ?? GENERIC_ERROR };

  await prisma.auditLog.create({
    data: {
      action: 'marketing.plan_approved',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { planId: resolved.planId, autoScheduled: result.scheduled ?? 0 },
    },
  });
  revalidatePath('/painel/campanhas');
  return {
    ok: true,
    message:
      result.scheduled !== undefined
        ? `Plano aprovado — ${result.scheduled} campanha(s) agendada(s) automaticamente dentro dos seus limites.`
        : 'Plano aprovado — agora aprove cada campanha.',
  };
}

export async function rejectPlanAction(
  _prevState: MarketingFormState,
  formData: FormData,
): Promise<MarketingFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedPlan(user.tenant.id, formData.get('planId'));
  if (!resolved.ok) return { message: resolved.message };

  const result = await rejectPlan(user.tenant.id, resolved.planId, user.id);
  if (!result.ok) return { message: result.reason ?? GENERIC_ERROR };

  await prisma.auditLog.create({
    data: {
      action: 'marketing.plan_rejected',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { planId: resolved.planId },
    },
  });
  revalidatePath('/painel/campanhas');
  return { ok: true, message: 'Plano rejeitado — nada foi enviado.' };
}

async function resolveOwnedPlanned(
  tenantId: string,
  raw: FormDataEntryValue | null,
): Promise<{ ok: true; plannedId: string } | { ok: false; message: string }> {
  if (typeof raw !== 'string' || !UUID_RE.test(raw)) {
    return { ok: false, message: 'Campanha inválida.' };
  }
  const planned = await prisma.plannedCampaign.findFirst({
    where: { id: raw, tenantId },
    select: { id: true },
  });
  if (!planned) return { ok: false, message: 'Campanha planejada não encontrada.' };
  return { ok: true, plannedId: planned.id };
}

/** Aprova UMA campanha planejada → Campaign SCHEDULED real + fila. */
export async function approvePlannedCampaignAction(
  _prevState: MarketingFormState,
  formData: FormData,
): Promise<MarketingFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedPlanned(user.tenant.id, formData.get('plannedId'));
  if (!resolved.ok) return { message: resolved.message };

  const result = await approvePlannedCampaign(user.tenant.id, resolved.plannedId, user.id);
  if (!result.ok) return { message: result.reason };

  await prisma.auditLog.create({
    data: {
      action: 'marketing.campaign_approved',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { campaignId: result.campaignId, recipients: result.recipients },
    },
  });
  revalidatePath('/painel/campanhas');
  return { ok: true, message: result.message };
}

export async function cancelPlannedCampaignAction(
  _prevState: MarketingFormState,
  formData: FormData,
): Promise<MarketingFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedPlanned(user.tenant.id, formData.get('plannedId'));
  if (!resolved.ok) return { message: resolved.message };

  const result = await cancelPlannedCampaign(user.tenant.id, resolved.plannedId, user.id);
  if (!result.ok) return { message: result.reason ?? GENERIC_ERROR };

  await prisma.auditLog.create({
    data: {
      action: 'marketing.campaign_cancelled',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { plannedId: resolved.plannedId },
    },
  });
  revalidatePath('/painel/campanhas');
  return { ok: true, message: 'Campanha cancelada.' };
}

async function resolveOwnedSegment(
  tenantId: string,
  raw: FormDataEntryValue | null,
): Promise<{ ok: true; segmentId: string } | { ok: false; message: string }> {
  if (typeof raw !== 'string' || !UUID_RE.test(raw))
    return { ok: false, message: 'Segmento inválido.' };
  const segment = await prisma.audienceSegment.findFirst({
    where: { id: raw, tenantId },
    select: { id: true },
  });
  if (!segment) return { ok: false, message: 'Segmento não encontrado.' };
  return { ok: true, segmentId: segment.id };
}

/** Recalcula o tamanho do segmento (dados reais, nunca snapshot velho). */
export async function recomputeSegmentAction(
  _prevState: MarketingFormState,
  formData: FormData,
): Promise<MarketingFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedSegment(user.tenant.id, formData.get('segmentId'));
  if (!resolved.ok) return { message: resolved.message };

  try {
    const size = await recomputeSegment(user.tenant.id, resolved.segmentId);
    revalidatePath('/painel/campanhas');
    return {
      ok: true,
      message:
        size === 1 ? 'Segmento recalculado: 1 contato.' : `Segmento recalculado: ${size} contatos.`,
    };
  } catch (error) {
    if (error instanceof Error) return { message: error.message };
    return { message: GENERIC_ERROR };
  }
}

/** Recomendações da IA sobre os resultados de uma campanha (rate-limited). */
export async function analyzeCampaignAction(
  _prevState: MarketingFormState,
  formData: FormData,
): Promise<MarketingFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  try {
    await enforceFixedWindowRateLimit(`marketing:analyze:${user.id}`, 10, 60 * 60);
  } catch {
    return { message: 'Limite de análises atingido — aguarde alguns minutos e tente de novo.' };
  }

  const campaignIdRaw = formData.get('campaignId');
  if (typeof campaignIdRaw !== 'string' || !UUID_RE.test(campaignIdRaw)) {
    return { message: 'Campanha inválida.' };
  }
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignIdRaw, tenantId: user.tenant.id },
    select: { id: true },
  });
  if (!campaign) return { message: 'Campanha não encontrada.' };

  const result = await generateCampaignRecommendations(user.tenant.id, campaign.id);
  if (!result) {
    return { message: 'Sem dados suficientes para analisar — envie a campanha primeiro.' };
  }

  revalidatePath(`/painel/campanhas/${campaign.id}`);
  return {
    ok: true,
    recommendations: result.recommendations,
    nextSteps: result.nextSteps,
    message: 'Análise concluída.',
  };
}
