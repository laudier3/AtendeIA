// ─── Acompanhamento comercial (follow-up) ──────────────────────────
// Ciclo: a IA propõe (DRAFT + AiDecision PROPOSED + sino) → o dono aprova
// (nível assistido — padrão da autonomia) → worker envia pelo caminho
// REAL de mensagens (janela 24h/template/opt-out/consentimento) → a
// resposta do cliente fecha o ciclo (REPLIED + re-qualificação).
// Worker-safe (sem server-only/next/*): usado por actions, sweep e worker.

import { prisma } from '@smartatende/database';

import type { AiChatProvider } from '@/lib/ai/provider';
import { getAiProvider } from '@/lib/ai/provider';
import { logAiUsage } from '@/lib/ai/agent-store';
import { isWhatsAppOptedOut } from '@/lib/whatsapp/marketing-opt-out';
import { loadWindowMap } from '@/lib/whatsapp/campaign-core';
import { tenantHasActiveSubscription } from '@/lib/subscription-core';
import { resolveQualificationModel } from './qualification-llm';
import { qualifyContact } from './qualification';
import { collectContactTranscript } from './transcript';
import { enqueueFollowUpNow, removeStaleFollowUpJob } from './follow-up-queue';

/** Limites do acompanhamento — política num lugar só (padrão do projeto). */
export const FOLLOWUP_LIMITS = {
  maxMessageChars: 900,
  /** Um acompanhamento vivo por contato (DRAFT..SENT). */
  maxActivePerContact: 1,
  /** Rascunhos aguardando aprovação por tenant. */
  maxPendingDraftsPerTenant: 10,
  /** Intervalo mínimo entre envios para o MESMO contato. */
  minDaysBetweenSends: 14,
  /** Rascunho sem decisão expira. */
  draftExpiryDays: 7,
} as const;

export type FollowUpStatusKey =
  'DRAFT' | 'APPROVED' | 'SENDING' | 'SENT' | 'REPLIED' | 'CLOSED' | 'CANCELLED' | 'FAILED';

export const ACTIVE_FOLLOWUP_STATUSES: FollowUpStatusKey[] = [
  'DRAFT',
  'APPROVED',
  'SENDING',
  'SENT',
];

export type ProposeFollowUpResult =
  { ok: true; followUpId: string; message: string } | { ok: false; reason: string };

const FOLLOWUP_PROMPT = `Você escreve UMA mensagem de acompanhamento comercial (follow-up) que uma empresa brasileira vai enviar a um cliente pelo WhatsApp, a partir do histórico real da conversa.

Responda APENAS com JSON válido, sem markdown, neste formato:
{"strategy":"...","message":"..."}

Regras:
- message: texto natural, pessoal e curto (máx. 900 caracteres), em pt-BR, sem aparência de spam, com UMA chamada para ação leve (ex.: "quer que eu confirme para você?").
- NUNCA invente preços, descontos, condições ou características de produtos/serviços. Só mencione o que apareceu na própria conversa (o assunto que o cliente perguntou, por exemplo).
- strategy: 1 frase curta explicando a abordagem (ex.: "retomar o assunto do orçamento que ficou sem resposta").
- Se o histórico não der contexto suficiente, escreva uma mensagem educada e genérica de reativação.`;

function asFollowUpDraft(raw: unknown): { strategy: string; message: string } | null {
  if (raw === null || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const strategy = typeof value['strategy'] === 'string' ? value['strategy'].slice(0, 200) : '';
  const message = typeof value['message'] === 'string' ? value['message'].slice(0, 900) : '';
  if (!strategy || !message) return null;
  return { strategy, message };
}

/** Registra uso do LLM sob o OWNER (mesmo padrão do reply-core). */
async function logUsageIfReal(
  tenantId: string,
  providerName: string,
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
      model: resolveQualificationModel(providerName),
      promptTokens: 0,
      completionTokens,
    });
  } catch (error) {
    console.warn('[commercial] falha ao registrar uso da IA:', error);
  }
}

/** Notificação de aprovação pendente no sino (deduplicada por followUp). */
async function notifyFollowUpProposal(
  tenantId: string,
  followUpId: string,
  contactId: string,
  contactName: string,
  strategy: string,
): Promise<void> {
  try {
    const existing = await prisma.notification.findFirst({
      where: { tenantId, kind: 'FOLLOWUP_PENDING_APPROVAL', refId: followUpId },
      select: { id: true },
    });
    if (existing) return;
    await prisma.notification.create({
      data: {
        tenantId,
        kind: 'FOLLOWUP_PENDING_APPROVAL',
        title: 'Acompanhamento proposto pela IA',
        body: `${contactName}: ${strategy.slice(0, 120)}`,
        link: `/painel/leads/${contactId}`,
        refId: followUpId,
      },
    });
  } catch (error) {
    console.warn('[commercial] falha ao notificar proposta de follow-up:', error);
  }
}

/**
 * Propõe um acompanhamento gerado por IA para o contato. Nunca envia nada
 * sozinho: cria DRAFT + decisão PROPOSED + notificação no sino.
 */
export async function proposeFollowUp(
  tenantId: string,
  contactId: string,
  input: {
    kind?: 'REENGAGEMENT' | 'RECOVERY' | 'POST_SALE';
    provider?: AiChatProvider;
    createdBy?: string;
  } = {},
): Promise<ProposeFollowUpResult> {
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, tenantId },
    select: { id: true, name: true, phone: true },
  });
  if (!contact) return { ok: false, reason: 'Contato não encontrado.' };
  if (!contact.phone)
    return { ok: false, reason: 'Contato sem telefone — não é possível acompanhar.' };

  // Consentimento: opt-out de marketing bloqueia NA PROPOSTA (nunca insistir).
  if (await isWhatsAppOptedOut(tenantId, contact.phone)) {
    return { ok: false, reason: 'Este contato pediu para não receber mensagens de marketing.' };
  }

  // Limites de frequência e volume.
  const [activeFollowUp, lastSent, pendingDrafts] = await Promise.all([
    prisma.followUp.findFirst({
      where: { tenantId, contactId, status: { in: ACTIVE_FOLLOWUP_STATUSES } },
      select: { id: true },
    }),
    prisma.followUp.findFirst({
      where: { tenantId, contactId, status: 'SENT' },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    }),
    prisma.followUp.count({
      where: { tenantId, status: 'DRAFT' },
    }),
  ]);
  if (activeFollowUp) {
    return { ok: false, reason: 'Já existe um acompanhamento ativo para este contato.' };
  }
  if (lastSent?.sentAt) {
    const days = (Date.now() - lastSent.sentAt.getTime()) / (24 * 60 * 60 * 1000);
    if (days < FOLLOWUP_LIMITS.minDaysBetweenSends) {
      return {
        ok: false,
        reason: `Um acompanhamento foi enviado há ${Math.ceil(days)} dia(s) — aguarde o intervalo mínimo de ${FOLLOWUP_LIMITS.minDaysBetweenSends} dias.`,
      };
    }
  }
  if (pendingDrafts >= FOLLOWUP_LIMITS.maxPendingDraftsPerTenant) {
    return {
      ok: false,
      reason:
        'Muitos acompanhamentos aguardando aprovação — aprove ou rejeite os pendentes primeiro.',
    };
  }

  const transcript = await collectContactTranscript(tenantId, contactId);
  if (transcript.messageCount < 2) {
    return {
      ok: false,
      reason: 'Este contato ainda não conversou o suficiente para um acompanhamento.',
    };
  }

  // Redação por LLM (injetável nos testes) — falha = honesta, sem rascunho.
  let draft: { strategy: string; message: string };
  try {
    const provider = input.provider ?? (await getAiProvider());
    const response = await provider.chatCompletion({
      messages: [
        { role: 'system', content: FOLLOWUP_PROMPT },
        { role: 'user', content: transcript.transcript },
      ],
      temperature: 0.5,
      maxTokens: 600,
      timeoutMs: 25_000,
    });
    const raw = response.content
      .trim()
      .replace(/^```json\s*/, '')
      .replace(/```$/, '')
      .trim();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      parsed = null;
    }
    const candidate = asFollowUpDraft(parsed);
    if (!candidate)
      return { ok: false, reason: 'A IA não conseguiu preparar a mensagem. Tente novamente.' };
    draft = candidate;
    await logUsageIfReal(tenantId, provider.name, response.usage?.completionTokens ?? 0);
  } catch (error) {
    console.warn('[commercial] falha na redação do follow-up:', error);
    return {
      ok: false,
      reason: 'Falha na IA ao preparar a mensagem. Tente novamente em instantes.',
    };
  }

  const kind = input.kind ?? 'REENGAGEMENT';
  const summary = draft.strategy.slice(0, 140);

  const followUp = await prisma.$transaction(async (tx) => {
    const decision = await tx.aiDecision.create({
      data: {
        tenantId,
        agent: 'COMMERCIAL',
        kind: 'follow_up_proposed',
        summary,
        status: 'PROPOSED',
      },
    });
    return tx.followUp.create({
      data: {
        tenantId,
        contactId,
        kind,
        origin: 'AI',
        strategy: draft.strategy,
        message: draft.message.slice(0, FOLLOWUP_LIMITS.maxMessageChars),
        decisionId: decision.id,
        createdById: input.createdBy ?? null,
      },
    });
  });

  await notifyFollowUpProposal(tenantId, followUp.id, contactId, contact.name, draft.strategy);

  return { ok: true, followUpId: followUp.id, message: 'Acompanhamento proposto pela IA.' };
}

export type ApproveFollowUpResult =
  | {
      ok: true;
      waiting?: 'FORA_DA_JANELA_24H' | 'SEM_CONEXAO_ATIVA' | 'ASSINATURA_INATIVA';
      message: string;
    }
  | { ok: false; reason: string };

/** Conexões ACTIVE com token não expirado (mesmo critério do core de campanhas). */
async function countActiveConnections(tenantId: string, now: Date): Promise<number> {
  return prisma.whatsAppConnection.count({
    where: {
      tenantId,
      status: 'ACTIVE',
      OR: [{ tokenExpiresAt: null }, { tokenExpiresAt: { gt: now } }],
    },
  });
}

/**
 * Aprova um DRAFT e enfileira o envio REAL. Checks honestos antes de
 * enfileirar (assinatura/conexão/janela de 24h) — sem template aprovado,
 * fora da janela o follow-up fica APROVADO aguardando (o sweep re-tenta
 * quando a janela reabrir); o worker re-valida tudo na hora H (fail-closed).
 * `opts.actor` = 'autonomy' registra a decisão como do MOTOR autônomo
 * (nível AUTONOMOUS) — o usuário não decide, os limites decidem.
 */
export async function approveFollowUp(
  tenantId: string,
  followUpId: string,
  userId: string | null,
  now: Date = new Date(),
  opts: { actor?: 'autonomy' } = {},
): Promise<ApproveFollowUpResult> {
  const actor = opts.actor ?? null;
  const followUp = await prisma.followUp.findFirst({
    where: { id: followUpId, tenantId },
    select: {
      id: true,
      contactId: true,
      status: true,
      templateName: true,
      decisionId: true,
    },
  });
  if (!followUp) return { ok: false, reason: 'Acompanhamento não encontrado.' };
  if (followUp.status !== 'DRAFT') {
    return { ok: false, reason: 'Este acompanhamento não está aguardando aprovação.' };
  }

  if (!(await tenantHasActiveSubscription(tenantId))) {
    return {
      ok: false,
      reason: 'Sua assinatura está inativa — reative o plano para enviar acompanhamentos.',
    };
  }

  const connections = await countActiveConnections(tenantId, now);
  if (connections === 0) {
    await prisma.followUp.update({
      where: { id: followUp.id },
      data: { status: 'APPROVED', statusError: 'SEM_CONEXAO_ATIVA', scheduledFor: now },
    });
    await markDecision(followUp.decisionId, 'APPROVED', userId, actor);
    return {
      ok: true,
      waiting: 'SEM_CONEXAO_ATIVA',
      message: 'Aprovado — mas nenhuma conexão de WhatsApp está ativa. O envio aguarda a conexão.',
    };
  }

  // Sem template aprovado: a janela de 24h da Meta decide (mesma regra das
  // campanhas). Fora dela → APROVADO aguardando nova interação do cliente.
  if (!followUp.templateName) {
    const windowMap = await loadWindowMap(tenantId, [followUp.contactId], now);
    if (!windowMap.has(followUp.contactId)) {
      await prisma.followUp.update({
        where: { id: followUp.id },
        data: {
          status: 'APPROVED',
          statusError: 'FORA_DA_JANELA_24H',
          scheduledFor: null,
        },
      });
      await markDecision(followUp.decisionId, 'APPROVED', userId, actor);
      return {
        ok: true,
        waiting: 'FORA_DA_JANELA_24H',
        message:
          'Aprovado — mas o contato está fora da janela de 24h do WhatsApp. O envio acontece assim que ele interagir novamente (ou cadastre um template aprovado na Meta).',
      };
    }
  }

  const decisionUpdate =
    followUp.decisionId === null
      ? []
      : [
          prisma.aiDecision.updateMany({
            where: { id: followUp.decisionId, status: 'PROPOSED' },
            data: {
              status: 'APPROVED',
              decidedById: actor ? null : userId,
              decidedAt: now,
              actor,
            },
          }),
        ];
  await prisma.$transaction([
    prisma.followUp.update({
      where: { id: followUp.id },
      data: { status: 'APPROVED', statusError: null, scheduledFor: now },
    }),
    ...decisionUpdate,
  ]);

  // Enfileira para JÁ; se a fila cair, o sweep re-enfileira (jobId dedupe
  // + remoção de job stale — lição do incidente de campanhas).
  await enqueueFollowUpNow(followUp.id);

  return { ok: true, message: 'Acompanhamento aprovado — o envio foi programado.' };
}

async function markDecision(
  decisionId: string | null,
  status: 'APPROVED' | 'REJECTED' | 'EXPIRED',
  userId: string | null,
  actor: 'autonomy' | null = null,
): Promise<void> {
  if (!decisionId) return;
  await prisma.aiDecision.updateMany({
    where: { id: decisionId, status: 'PROPOSED' },
    data: {
      status,
      decidedById: actor ? null : userId,
      decidedAt: new Date(),
      ...(actor ? { actor } : {}),
    },
  });
}

/** Rejeita um DRAFT — nada é enviado e a decisão fica REJECTED. */
export async function rejectFollowUp(
  tenantId: string,
  followUpId: string,
  userId: string,
): Promise<{ ok: boolean; reason?: string }> {
  const followUp = await prisma.followUp.findFirst({
    where: { id: followUpId, tenantId },
    select: { id: true, status: true, decisionId: true },
  });
  if (!followUp) return { ok: false, reason: 'Acompanhamento não encontrado.' };
  if (followUp.status !== 'DRAFT') {
    return { ok: false, reason: 'Este acompanhamento não está aguardando aprovação.' };
  }
  const decisionUpdate =
    followUp.decisionId === null
      ? []
      : [
          prisma.aiDecision.updateMany({
            where: { id: followUp.decisionId },
            data: {
              status: 'REJECTED',
              decidedById: userId,
              decidedAt: new Date(),
              rejectReason: 'rejeitado pelo usuário',
            },
          }),
        ];
  await prisma.$transaction([
    prisma.followUp.update({ where: { id: followUp.id }, data: { status: 'CANCELLED' } }),
    ...decisionUpdate,
  ]);
  return { ok: true };
}

/** Cancela DRAFT/APPROVED (nunca SENDING/SENT — envio em voo não para por design). */
export async function cancelFollowUp(
  tenantId: string,
  followUpId: string,
  userId: string,
): Promise<{ ok: boolean; reason?: string }> {
  const followUp = await prisma.followUp.findFirst({
    where: { id: followUpId, tenantId },
    select: { id: true, status: true, decisionId: true },
  });
  if (!followUp) return { ok: false, reason: 'Acompanhamento não encontrado.' };
  if (followUp.status !== 'DRAFT' && followUp.status !== 'APPROVED') {
    return { ok: false, reason: 'Este acompanhamento não pode mais ser cancelado.' };
  }
  const decisionUpdate =
    followUp.decisionId === null
      ? []
      : [
          prisma.aiDecision.updateMany({
            where: { id: followUp.decisionId },
            data: { status: 'EXPIRED', decidedById: userId, decidedAt: new Date() },
          }),
        ];
  await prisma.$transaction([
    prisma.followUp.update({ where: { id: followUp.id }, data: { status: 'CANCELLED' } }),
    ...decisionUpdate,
  ]);
  return { ok: true };
}

/**
 * Tenta novamente um follow-up FAILED ou APROVED-aguardando (janela/conexão):
 * re-checa os gates e re-enfileira. A janela de 24h é reavaliada AGORA.
 */
export async function retryFollowUp(
  tenantId: string,
  followUpId: string,
  userId: string,
  now: Date = new Date(),
): Promise<ApproveFollowUpResult> {
  const followUp = await prisma.followUp.findFirst({
    where: { id: followUpId, tenantId },
    select: { id: true, contactId: true, status: true, templateName: true, messageId: true },
  });
  if (!followUp) return { ok: false, reason: 'Acompanhamento não encontrado.' };
  if (followUp.status !== 'FAILED' && followUp.status !== 'APPROVED') {
    return { ok: false, reason: 'Este acompanhamento não pode ser reenviado.' };
  }

  if (!(await tenantHasActiveSubscription(tenantId))) {
    return { ok: false, reason: 'Sua assinatura está inativa.' };
  }
  if ((await countActiveConnections(tenantId, now)) === 0) {
    await prisma.followUp.update({
      where: { id: followUp.id },
      data: { status: 'APPROVED', statusError: 'SEM_CONEXAO_ATIVA', attempts: 0 },
    });
    return {
      ok: true,
      waiting: 'SEM_CONEXAO_ATIVA',
      message: 'Nenhuma conexão de WhatsApp ativa — o envio aguarda a conexão.',
    };
  }
  if (!followUp.templateName) {
    const windowMap = await loadWindowMap(tenantId, [followUp.contactId], now);
    if (!windowMap.has(followUp.contactId)) {
      await prisma.followUp.update({
        where: { id: followUp.id },
        data: {
          status: 'APPROVED',
          statusError: 'FORA_DA_JANELA_24H',
          scheduledFor: null,
          attempts: 0,
        },
      });
      return {
        ok: true,
        waiting: 'FORA_DA_JANELA_24H',
        message:
          'Ainda fora da janela de 24h — o envio acontece quando o contato interagir novamente.',
      };
    }
  }

  await prisma.followUp.update({
    where: { id: followUp.id },
    data: { status: 'APPROVED', statusError: null, scheduledFor: now, attempts: 0 },
  });
  await removeStaleFollowUpJob(followUp.id);
  await enqueueFollowUpNow(followUp.id);
  return { ok: true, message: 'Acompanhamento reenviado para a fila.' };
}

/**
 * Fecha o ciclo quando o cliente responde após o envio (chamado pelo
 * sweep): SENT → REPLIED + re-qualificação com IA (resposta é sinal forte).
 */
export async function recordFollowUpReply(tenantId: string, followUpId: string): Promise<boolean> {
  const followUp = await prisma.followUp.findFirst({
    where: { id: followUpId, tenantId, status: 'SENT', repliedAt: null },
    select: { id: true, contactId: true, sentAt: true },
  });
  if (!followUp || !followUp.sentAt) return false;

  const inbound = await prisma.message.findFirst({
    where: {
      direction: 'INBOUND',
      createdAt: { gt: followUp.sentAt },
      conversation: { tenantId, contactId: followUp.contactId, deletedAt: null },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!inbound) return false;

  await prisma.followUp.update({
    where: { id: followUp.id },
    data: { status: 'REPLIED', repliedAt: new Date() },
  });

  // Re-qualifica com IA (melhor esforço — nunca derruba o sweep).
  try {
    await qualifyContact(tenantId, followUp.contactId, { useAi: true });
  } catch (error) {
    console.warn('[commercial] falha na re-qualificação pós-resposta:', error);
  }
  return true;
}

/** Expira rascunhos sem decisão (sweep diário) — decisão EXPIRED. */
export async function expireStaleFollowUpDrafts(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - FOLLOWUP_LIMITS.draftExpiryDays * 24 * 60 * 60 * 1000);
  const stale = await prisma.followUp.findMany({
    where: { status: 'DRAFT', createdAt: { lt: cutoff } },
    select: { id: true, decisionId: true },
    take: 100,
  });
  for (const followUp of stale) {
    const decisionUpdate =
      followUp.decisionId === null
        ? []
        : [
            prisma.aiDecision.updateMany({
              where: { id: followUp.decisionId },
              data: { status: 'EXPIRED' },
            }),
          ];
    await prisma.$transaction([
      prisma.followUp.update({ where: { id: followUp.id }, data: { status: 'CANCELLED' } }),
      ...decisionUpdate,
    ]);
  }
  return stale.length;
}

/** Follow-ups do tenant para a aba de acompanhamentos (mais recentes primeiro). */
export async function listTenantFollowUps(
  tenantId: string,
  input: { status?: FollowUpStatusKey; limit?: number } = {},
) {
  const limit = Math.min(input.limit ?? 50, 100);
  const where = input.status ? { tenantId, status: input.status } : { tenantId };
  const rows = await prisma.followUp.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      contactId: true,
      contact: { select: { name: true, phone: true } },
      kind: true,
      origin: true,
      strategy: true,
      message: true,
      status: true,
      statusError: true,
      scheduledFor: true,
      sentAt: true,
      repliedAt: true,
      createdAt: true,
    },
  });
  return rows;
}

/** Follow-ups de UM contato (card do detalhe). */
export async function listContactFollowUps(tenantId: string, contactId: string) {
  return prisma.followUp.findMany({
    where: { tenantId, contactId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      kind: true,
      origin: true,
      strategy: true,
      message: true,
      status: true,
      statusError: true,
      scheduledFor: true,
      sentAt: true,
      repliedAt: true,
      createdAt: true,
    },
  });
}
