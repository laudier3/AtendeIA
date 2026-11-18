// ─── Planejador estratégico de campanhas (Marketing Autônomo) ───────
// A IA analisa a base de conhecimento REAL do tenant e propõe um
// calendário de campanhas — ou decide NÃO enviar (com justificativa).
// Nada sai daqui executado: tudo vira PROPOSTA (CampaignPlan PROPOSED +
// PlannedCampaign DRAFT + segmento AI) aguardando aprovação do dono.
// Validação estrita do que o LLM devolve: oferta só do catálogo,
// critérios só dos tipos conhecidos, mensagem ≤900, máx. 5 campanhas.
// Worker-safe (sem server-only/next/*).

import { prisma } from '@smartatende/database';

import type { AiChatProvider } from '@/lib/ai/provider';
import { getAiProvider } from '@/lib/ai/provider';
import { logAiUsage } from '@/lib/ai/agent-store';
import {
  computeSegment,
  parseSegmentCriteria,
  type SegmentCriteria,
  type SegmentRule,
} from './criteria';
import { getMarketingKnowledge, hasMarketingKnowledge, knowledgeToPromptJson } from './knowledge';
import { proposeSendTime } from './scheduling';

export const PLAN_LIMITS = {
  maxCampaignsPerPlan: 5,
  minDaysBetweenPlans: 7,
  maxPendingPlansPerTenant: 2,
  messageMaxChars: 900,
} as const;

export type PlanProposeResult =
  | { ok: true; planId: string; campaignCount: number; summary: string }
  | { ok: false; reason: string };

const PLANNER_PROMPT = `Você é o estrategista de marketing de uma empresa brasileira que atende clientes pelo WhatsApp. Você recebe os dados CONFIRMADOS da empresa (catálogo, público, resultados de campanhas) e decide se um calendário de campanhas faz sentido AGORA.

Responda APENAS com JSON válido, sem markdown, neste formato:
{"shouldPlan":true,"reason":"","campaigns":[{"title":"","objective":"","strategy":"","audienceRules":[{"kind":"stage","stage":"RECOVERABLE"}],"offerServiceId":null,"message":"","offsetDays":3,"preferredPeriod":"morning"}]}

Regras:
- shouldPlan: false quando não há oportunidade clara (ex.: público sem engajamento, nada a divulgar) — "reason" explica a decisão. NÃO crie campanhas só para preencher o calendário.
- campaigns: no máximo 5. Cada uma com objetivo claro (recuperar clientes inativos, divulgar um serviço, recompra, relacionamento, data comemorativa...).
- audienceRules: 1-3 regras do catálogo: {"kind":"stage","stage":"INTERESTED|NEGOTIATING|RECOVERABLE|INACTIVE|CLIENT"} | {"kind":"temperature","temperature":"HOT|WARM|COLD"} | {"kind":"client"} | {"kind":"interested_in","interest":"texto curto"} | {"kind":"inactive_days","minDays":N} | {"kind":"bought_service","serviceId":"uuid do catálogo"} | {"kind":"requested_quote"} | {"kind":"recurring"} | {"kind":"high_value","minCents":N} | {"kind":"received_campaign"}.
- offerServiceId: id EXATO de um serviço do catálogo fornecido (ou null se a campanha não divulga um serviço específico).
- message: texto natural em pt-BR, pessoal e curto (máx. 900 caracteres), sem aparência de spam, com UMA chamada para ação leve. NUNCA invente preços, descontos, condições ou características: use apenas o que está nos dados fornecidos.
- offsetDays: 1-30 (dias a partir de hoje para a primeira ocorrência da janela de engajamento).
- preferredPeriod: "morning" | "afternoon" | "evening" — preferência de período (a data exata é calculada pelo histórico de engajamento real).
- strategy: 1-2 frases explicando a abordagem.`;

type RawPlannedCampaign = {
  title: string;
  objective: string;
  strategy: string;
  audienceRules: SegmentRule[];
  offerServiceId: string | null;
  message: string;
  offsetDays: number;
  preferredPeriod: string;
};

function parsePlanResponse(
  raw: unknown,
  serviceIds: Set<string>,
): { shouldPlan: boolean; reason: string; campaigns: RawPlannedCampaign[] } | null {
  if (raw === null || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const shouldPlan = value['shouldPlan'] === true;
  const reason = typeof value['reason'] === 'string' ? value['reason'].slice(0, 500) : '';
  const rawCampaigns = Array.isArray(value['campaigns']) ? value['campaigns'] : [];
  if (shouldPlan && (rawCampaigns.length === 0 || !reason)) return null;

  const campaigns: RawPlannedCampaign[] = [];
  for (const item of rawCampaigns.slice(0, PLAN_LIMITS.maxCampaignsPerPlan)) {
    if (item === null || typeof item !== 'object') continue;
    const campaign = item as Record<string, unknown>;
    const criteria = parseSegmentCriteria({ version: 1, rules: campaign['audienceRules'] });
    if (!criteria) continue;
    const message =
      typeof campaign['message'] === 'string'
        ? campaign['message'].slice(0, PLAN_LIMITS.messageMaxChars)
        : '';
    if (message.length < 20) continue;
    const offerServiceId =
      typeof campaign['offerServiceId'] === 'string' && serviceIds.has(campaign['offerServiceId'])
        ? campaign['offerServiceId']
        : null;
    const offsetDays = Number(campaign['offsetDays']);
    campaigns.push({
      title:
        (typeof campaign['title'] === 'string' ? campaign['title'].slice(0, 120) : '').trim() ||
        'Campanha',
      objective:
        typeof campaign['objective'] === 'string' ? campaign['objective'].slice(0, 300) : '',
      strategy: typeof campaign['strategy'] === 'string' ? campaign['strategy'].slice(0, 300) : '',
      audienceRules: criteria.rules,
      offerServiceId,
      message,
      offsetDays: Number.isFinite(offsetDays)
        ? Math.min(30, Math.max(1, Math.round(offsetDays)))
        : 3,
      preferredPeriod:
        campaign['preferredPeriod'] === 'morning' ||
        campaign['preferredPeriod'] === 'afternoon' ||
        campaign['preferredPeriod'] === 'evening'
          ? (campaign['preferredPeriod'] as string)
          : 'morning',
    });
  }
  if (shouldPlan && campaigns.length === 0) return null;
  return { shouldPlan, reason, campaigns };
}

async function logUsageIfReal(
  tenantId: string,
  model: string,
  completionTokens: number,
): Promise<void> {
  const owner = await prisma.userTenant.findFirst({
    where: { tenantId, role: 'OWNER' },
    select: { userId: true },
  });
  if (!owner) {
    console.warn(`[marketing] tenant ${tenantId} sem OWNER — uso de IA não registrado.`);
    return;
  }
  try {
    await logAiUsage({
      tenantId,
      userId: owner.userId,
      conversationId: null,
      model,
      promptTokens: 0,
      completionTokens,
    });
  } catch (error) {
    console.warn('[marketing] falha ao registrar uso da IA:', error);
  }
}

/**
 * Propõe o plano de campanhas do tenant. Gates SEM LLM: conhecimento
 * mínimo (catálogo + contatos com mensagens), sem plano recente e sem
 * pendências demais. Persiste plano PROPOSED + campanhas DRAFT + segmentos
 * AI (com tamanho real) + decisão + sino. Nunca executa nada.
 */
export async function proposeCampaignPlan(
  tenantId: string,
  input: { provider?: AiChatProvider; now?: Date } = {},
): Promise<PlanProposeResult> {
  const now = input.now ?? new Date();

  if (!(await hasMarketingKnowledge(tenantId))) {
    return {
      ok: false,
      reason:
        'Dados insuficientes para planejar: cadastre serviços ativos no catálogo e tenha contatos com conversas no WhatsApp.',
    };
  }

  const [pendingPlans, recentPlan] = await Promise.all([
    prisma.campaignPlan.count({ where: { tenantId, status: 'PROPOSED' } }),
    prisma.campaignPlan.findFirst({
      where: {
        tenantId,
        status: { in: ['PROPOSED', 'APPROVED'] },
        createdAt: {
          gt: new Date(now.getTime() - PLAN_LIMITS.minDaysBetweenPlans * 24 * 60 * 60 * 1000),
        },
      },
      select: { id: true },
    }),
  ]);
  if (pendingPlans >= PLAN_LIMITS.maxPendingPlansPerTenant) {
    return {
      ok: false,
      reason: 'Já há planos aguardando sua decisão — aprove ou rejeite antes de pedir outro.',
    };
  }
  if (recentPlan) {
    return {
      ok: false,
      reason: 'Um plano foi proposto nos últimos 7 dias — aguarde o intervalo entre planejamentos.',
    };
  }

  const knowledge = await getMarketingKnowledge(tenantId);
  if (!knowledge) return { ok: false, reason: 'Empresa não encontrada.' };
  const serviceIds = new Set(knowledge.services.map((service) => service.id));

  // Análise por LLM (injetável nos testes) — falha é honesta, sem plano.
  let parsed: { shouldPlan: boolean; reason: string; campaigns: RawPlannedCampaign[] };
  try {
    const provider = input.provider ?? (await getAiProvider());
    const response = await provider.chatCompletion({
      messages: [
        { role: 'system', content: PLANNER_PROMPT },
        { role: 'user', content: knowledgeToPromptJson(knowledge) },
      ],
      temperature: 0.4,
      maxTokens: 2000,
      timeoutMs: 40_000,
    });
    const raw = response.content
      .trim()
      .replace(/^```json\s*/, '')
      .replace(/```$/, '')
      .trim();
    let json: unknown = null;
    try {
      json = JSON.parse(raw) as unknown;
    } catch {
      json = null;
    }
    const candidate = parsePlanResponse(json, serviceIds);
    if (!candidate) {
      return {
        ok: false,
        reason: 'A IA não conseguiu montar o plano. Tente novamente em instantes.',
      };
    }
    parsed = candidate;
    const model =
      process.env.AI_MODEL ?? (provider.name === 'openai' ? 'gpt-4o-mini' : 'deepseek-chat');
    await logUsageIfReal(tenantId, model, response.usage?.completionTokens ?? 0);
  } catch (error) {
    console.warn('[marketing] falha na proposta de plano:', error);
    return { ok: false, reason: 'Falha na IA ao montar o plano. Tente novamente em instantes.' };
  }

  if (!parsed.shouldPlan) {
    // Decisão honesta de NÃO enviar também fica registrada (feed).
    const decision = await prisma.aiDecision.create({
      data: {
        tenantId,
        agent: 'MARKETING',
        kind: 'campaign_plan_skipped',
        summary: `IA decidiu não enviar campanhas agora: ${parsed.reason.slice(0, 200)}`,
        status: 'EXECUTED',
      },
    });
    return {
      ok: true,
      planId: decision.id,
      campaignCount: 0,
      summary: parsed.reason,
    };
  }

  // Monta plano + campanhas + segmentos (tamanhos REAIS calculados agora).
  const plan = await prisma.$transaction(async (tx) => {
    const created = await tx.campaignPlan.create({
      data: {
        tenantId,
        title: `Plano de marketing — ${now.toISOString().slice(0, 10)}`,
        objective:
          parsed.campaigns
            .map((campaign) => campaign.objective)
            .filter(Boolean)
            .join(' | ')
            .slice(0, 500) || 'Impulsionar vendas e relacionamento.',
        strategy: parsed.reason.slice(0, 500),
        summary: `Plano com ${parsed.campaigns.length} campanha(s) proposta(s) pela IA: ${parsed.reason.slice(0, 180)}`,
        periodStart: now,
        periodEnd: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    for (const campaign of parsed.campaigns) {
      const criteria: SegmentCriteria = { version: 1, rules: campaign.audienceRules };
      const segment = await tx.audienceSegment.create({
        data: {
          tenantId,
          name: campaign.title.slice(0, 80),
          description: campaign.strategy.slice(0, 200) || null,
          criteria: criteria as unknown as object,
          origin: 'AI',
        },
      });
      const sendTime = await proposeSendTime(tenantId, { now, offsetDays: campaign.offsetDays });
      await tx.plannedCampaign.create({
        data: {
          tenantId,
          planId: created.id,
          title: campaign.title,
          objective: campaign.objective,
          strategy: campaign.strategy,
          message: campaign.message,
          offerServiceId: campaign.offerServiceId,
          segmentId: segment.id,
          proposedFor: sendTime.proposedFor,
        },
      });
    }
    return created;
  });

  // Tamanhos dos segmentos (fora da transação — queries pesadas).
  const planned = await prisma.plannedCampaign.findMany({
    where: { planId: plan.id },
    select: { segmentId: true },
  });
  for (const campaign of planned) {
    if (!campaign.segmentId) continue;
    try {
      await computeSegment(tenantId, campaign.segmentId);
    } catch (error) {
      console.warn('[marketing] falha ao calcular segmento do plano:', error);
    }
  }

  // Registro de decisão para o feed da Central (Fase 6).
  await prisma.aiDecision.create({
    data: {
      tenantId,
      agent: 'MARKETING',
      kind: 'campaign_plan_proposed',
      summary: plan.summary,
      status: 'PROPOSED',
    },
  });
  await prisma.notification.create({
    data: {
      tenantId,
      kind: 'PLAN_PENDING_APPROVAL',
      title: 'Plano de campanhas proposto pela IA',
      body: plan.summary.slice(0, 120),
      link: '/painel/campanhas?aba=planejamento',
      refId: plan.id,
    },
  });

  return {
    ok: true,
    planId: plan.id,
    campaignCount: parsed.campaigns.length,
    summary: plan.summary,
  };
}
