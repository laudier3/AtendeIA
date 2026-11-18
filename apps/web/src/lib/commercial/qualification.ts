// ─── Qualificação comercial (orquestração) ─────────────────────────
// Regras determinísticas (autoritativas) + análise LLM (refinamento) —
// cada execução grava UMA linha em ContactQualification (histórico) e
// atualiza o snapshot de Contact (commercialStage/temperature/
// conversionScore/lastQualifiedAt) + transições em ContactStageEvent.
// Worker-safe (sem server-only/next/*): usado por actions, sweep e worker.

import { prisma } from '@smartatende/database';

import { getAiProvider, type AiChatProvider } from '@/lib/ai/provider';
import { logAiUsage } from '@/lib/ai/agent-store';
import { isWhatsAppOptedOut } from '@/lib/whatsapp/marketing-opt-out';
import { evaluateCommercialRules } from './qualification-rules';
import {
  analyzeQualificationWithAi,
  resolveQualificationModel,
  type AiQualification,
  type QualificationSignals,
} from './qualification-llm';
import { transitionContactStage, type ContactStageKey, type TemperatureKey } from './stages';
import { collectContactTranscript } from './transcript';

export type QualifyResult = {
  contactId: string;
  /** 'AI' | 'RULES' | 'NONE' — NONE = nada mudou e nada foi gravado. */
  source: 'AI' | 'RULES' | 'NONE';
  temperature: TemperatureKey | null;
  score: number | null;
  probability: number | null;
  stage: ContactStageKey | null;
  stageChanged: boolean;
  justification: string;
};

export type QualifyInput = {
  /** false = só regras (custo zero de LLM — usado no sweep em massa). */
  useAi?: boolean;
  provider?: AiChatProvider;
  now?: Date;
  /** Não grava linha de qualificação quando nada mudou (sweep diário). */
  persistOnlyOnChange?: boolean;
};

type ContactContext = {
  id: string;
  stage: ContactStageKey;
  type: 'LEAD' | 'CLIENT';
  temperature: TemperatureKey | null;
  score: number | null;
  phone: string | null;
  hasPayment: boolean;
  hasConfirmedAppointment: boolean;
  optedOut: boolean;
  messageCount: number;
  lastActivityAt: Date | null;
};

async function loadContext(tenantId: string, contactId: string): Promise<ContactContext | null> {
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, tenantId },
    select: {
      id: true,
      commercialStage: true,
      type: true,
      temperature: true,
      conversionScore: true,
      phone: true,
    },
  });
  if (!contact) return null;

  const [payments, appointments, transcript] = await Promise.all([
    prisma.payment.count({ where: { tenantId, contactId, status: 'PAID' } }),
    prisma.appointment.count({
      where: { tenantId, contactId, status: { in: ['CONFIRMED', 'COMPLETED'] } },
    }),
    collectContactTranscript(tenantId, contactId),
  ]);

  let optedOut = false;
  if (contact.phone) {
    try {
      optedOut = await isWhatsAppOptedOut(tenantId, contact.phone);
    } catch {
      optedOut = false; // opt-out indisponível nunca bloqueia qualificação
    }
  }

  return {
    id: contact.id,
    stage: contact.commercialStage,
    type: contact.type,
    temperature: contact.temperature,
    score: contact.conversionScore,
    phone: contact.phone,
    hasPayment: payments > 0,
    hasConfirmedAppointment: appointments > 0,
    optedOut,
    messageCount: transcript.messageCount,
    lastActivityAt: transcript.lastActivityAt,
  };
}

/** Registra o uso do LLM sob o OWNER do tenant (padrão do reply-core). */
async function logUsageIfReal(
  tenantId: string,
  model: string,
  promptTokens: number,
  completionTokens: number,
): Promise<void> {
  const owner = await prisma.userTenant.findFirst({
    where: { tenantId, role: 'OWNER' },
    select: { userId: true },
  });
  if (!owner) {
    console.warn(`[commercial] tenant ${tenantId} sem OWNER — uso de IA não registrado.`);
    return;
  }
  try {
    await logAiUsage({
      tenantId,
      userId: owner.userId,
      conversationId: null,
      model,
      promptTokens,
      completionTokens,
    });
  } catch (error) {
    console.warn('[commercial] falha ao registrar uso da IA:', error);
  }
}

/**
 * Qualifica UM contato. Regras decidem o obrigatório; a IA refina o resto
 * (temperatura/score/probabilidade/sinais/justificativa) e pode promover
 * NEW/QUALIFYING → INTERESTED com sinais quentes. Nunca inventa compra.
 */
export async function qualifyContact(
  tenantId: string,
  contactId: string,
  input: QualifyInput = {},
): Promise<QualifyResult> {
  const now = input.now ?? new Date();
  const context = await loadContext(tenantId, contactId);
  if (!context) throw new Error('Contato não encontrado.');

  const rules = evaluateCommercialRules({
    now,
    currentStage: context.stage,
    currentType: context.type,
    messageCount: context.messageCount,
    lastActivityAt: context.lastActivityAt,
    hasPayment: context.hasPayment,
    hasConfirmedAppointment: context.hasConfirmedAppointment,
    optedOut: context.optedOut,
  });

  // ── Análise LLM (opcional) — nunca sobrescreve decisão autoritativa ──
  let ai: AiQualification | null = null;
  let aiModel: string | null = null;
  if (input.useAi && !rules.force && context.messageCount >= 2) {
    const transcript = await collectContactTranscript(tenantId, contactId);
    if (transcript.transcript.trim().length >= 20) {
      try {
        const provider = input.provider ?? (await getAiProvider());
        const analysis = await analyzeQualificationWithAi({
          provider,
          transcript: transcript.transcript,
          messageIds: transcript.messageIds,
        });
        if (analysis) {
          ai = analysis.qualification;
          aiModel = resolveQualificationModel(provider.name);
          await logUsageIfReal(tenantId, aiModel, analysis.promptTokens, analysis.completionTokens);
        }
      } catch (error) {
        console.warn('[commercial] falha na análise de qualificação por IA:', error);
      }
    }
  }

  // ── Merge: regra autoritativa vence; IA refina o resto ──
  const temperature = ai?.temperature ?? rules.temperature ?? context.temperature;
  const score = ai?.score ?? rules.score ?? context.score;
  const probability = ai?.probability ?? null;
  const signals: QualificationSignals = ai?.signals ?? {
    intent: '',
    need: '',
    interests: [],
    objections: [],
    urgency: '',
  };
  const justification = ai?.justification || rules.justification;

  // Etapa — precedência: regra AUTORITATIVA > promoção da IA (quente/morno
  // em NEW/QUALIFYING) > default suave das regras (QUALIFYING) > nada.
  const aiPromotes =
    ai !== null &&
    (context.stage === 'NEW' || context.stage === 'QUALIFYING') &&
    (ai.temperature === 'HOT' || ai.temperature === 'WARM');

  let toStage: ContactStageKey | null = null;
  let stageReason: string | null = null;
  if (rules.force && rules.stage) {
    toStage = rules.stage;
    stageReason = rules.stageReason;
  } else if (aiPromotes) {
    toStage = 'INTERESTED';
    stageReason = 'ai:qualification';
  } else if (rules.stage) {
    toStage = rules.stage;
    stageReason = rules.stageReason;
  }

  // Nada mudou e já existe qualificação → não grava (sweep econômico).
  const changed =
    toStage !== null ||
    temperature !== context.temperature ||
    (score !== null && context.score !== null && Math.abs(score - context.score) > 10);
  const hasHistory = context.score !== null || context.lastActivityAt === null;
  if (input.persistOnlyOnChange && !changed && hasHistory && !ai) {
    return {
      contactId: context.id,
      source: 'NONE',
      temperature,
      score,
      probability,
      stage: context.stage,
      stageChanged: false,
      justification,
    };
  }

  let stageChanged = false;
  if (toStage) {
    const transition = await transitionContactStage({
      tenantId,
      contactId: context.id,
      toStage,
      reason: stageReason ?? 'rules',
      actor: ai ? 'ai' : 'system',
    });
    stageChanged = transition.changed;
  }

  await prisma.$transaction([
    prisma.contactQualification.create({
      data: {
        tenantId,
        contactId: context.id,
        temperature: temperature ?? 'COLD',
        score: score ?? 0,
        probability,
        signals: signals as unknown as object,
        evidence: (ai?.evidence ?? []) as unknown as object,
        justification,
        source: ai ? 'AI' : 'RULES',
        model: aiModel,
      },
    }),
    prisma.contact.update({
      where: { id: context.id },
      data: {
        temperature,
        conversionScore: score,
        lastQualifiedAt: now,
      },
    }),
  ]);

  return {
    contactId: context.id,
    source: ai ? 'AI' : 'RULES',
    temperature,
    score,
    probability,
    stage: toStage ?? context.stage,
    stageChanged,
    justification,
  };
}

/** Última qualificação do contato (para o card do detalhe). */
export async function getLatestQualification(
  tenantId: string,
  contactId: string,
): Promise<{
  temperature: TemperatureKey;
  score: number;
  probability: number | null;
  signals: QualificationSignals;
  evidence: Array<{ messageId: string; quote: string }>;
  justification: string;
  source: string;
  createdAt: Date;
} | null> {
  const row = await prisma.contactQualification.findFirst({
    where: { tenantId, contactId },
    orderBy: { createdAt: 'desc' },
    select: {
      temperature: true,
      score: true,
      probability: true,
      signals: true,
      evidence: true,
      justification: true,
      source: true,
      createdAt: true,
    },
  });
  if (!row) return null;
  return {
    ...row,
    signals: row.signals as unknown as QualificationSignals,
    evidence: row.evidence as unknown as Array<{ messageId: string; quote: string }>,
  };
}
