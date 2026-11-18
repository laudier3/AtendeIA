// ─── Envio real de follow-up (worker-safe) ─────────────────────────
// MESMAS regras do envio de campanhas (fail-closed): claim atômico
// APPROVED|SENDING → SENDING; gates de assinatura/conexões; opt-out;
// janela de 24h sem template aprovado; validação do template na Meta;
// erros POR DESTINATÁRIO viram FAILED com código — erro de INFRA relança
// (retry BullMQ). Gates de negócio (sem conexão/assinatura/janela) NÃO
// falham o job: voltam a APPROVED aguardando (o sweep re-enfileira).

import { prisma } from '@smartatende/database';

import { tenantHasActiveSubscription } from '@/lib/subscription-core';
import { decryptSecret } from '@/lib/whatsapp/crypto';
import {
  getMessageTemplates,
  isDefinitiveConnectionError,
  sendWhatsAppTemplateMessage,
  sendWhatsAppTextMessage,
  WhatsAppGraphApiError,
} from '@/lib/whatsapp/graph';
import {
  isWhatsAppOptedOut,
  normalizePhoneDigits,
  registerWhatsAppOptOut,
} from '@/lib/whatsapp/marketing-opt-out';
import { validateMarketingTemplate } from '@/lib/whatsapp/template-validation';
import { loadWindowMap } from '@/lib/whatsapp/campaign-core';
import {
  appendMessageAndTouch,
  getOrCreateOpenConversation,
} from '@/lib/whatsapp/conversation-core';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';
import { previewFromBody } from '@/lib/whatsapp/inbound-core';

const VALID_WA_ID = /^[1-9]\d{7,14}$/;

export type FollowUpSendResult = {
  status: 'SENT' | 'WAITING' | 'SKIPPED';
  reason?: string;
};

type ConnectionCandidate = {
  id: string;
  phoneNumberId: string;
  businessAccountId: string;
  accessTokenEncrypted: string;
};

/**
 * Processa UM follow-up aprovado. WAITING = gate de negócio (sem conexão,
 * assinatura inativa, janela fechada, template inválido) — o follow-up
 * continua APROVADO com statusError e o sweep tenta de novo depois.
 * Lança só em erro de INFRA (retry BullMQ; na última tentativa o
 * processador converte em FAILED FALHA_INTERNA via failFollowUpExhausted).
 */
export async function processFollowUp(
  followUpId: string,
  deps: { now?: Date } = {},
): Promise<FollowUpSendResult> {
  const now = deps.now ?? new Date();

  // Claim atômico: APPROVED (1ª vez) ou SENDING (retry do MESMO job).
  const claim = await prisma.followUp.updateMany({
    where: {
      id: followUpId,
      status: { in: ['APPROVED', 'SENDING'] },
      OR: [{ scheduledFor: null }, { scheduledFor: { lte: now } }],
    },
    data: { status: 'SENDING', lastAttemptAt: now },
  });
  if (claim.count === 0) {
    const current = await prisma.followUp.findUnique({
      where: { id: followUpId },
      select: { status: true },
    });
    return { status: 'SKIPPED', reason: current ? `current:${current.status}` : 'missing' };
  }

  const followUp = await prisma.followUp.findUnique({
    where: { id: followUpId },
    select: {
      tenantId: true,
      contactId: true,
      message: true,
      templateName: true,
      templateLanguage: true,
      decisionId: true,
      contact: { select: { phone: true } },
    },
  });
  if (!followUp) return { status: 'SKIPPED', reason: 'missing' };

  const wait = async (code: string, reason?: string): Promise<FollowUpSendResult> => {
    await prisma.followUp.updateMany({
      where: { id: followUpId, status: 'SENDING' },
      data: { status: 'APPROVED', statusError: code, scheduledFor: null, lastAttemptAt: now },
    });
    return { status: 'WAITING', reason: reason ?? code };
  };

  // Gate 1: assinatura ativa (igual ao core de campanhas).
  if (!(await tenantHasActiveSubscription(followUp.tenantId))) {
    return wait('ASSINATURA_INATIVA');
  }

  // Gate 2: conexões ACTIVE com token não expirado.
  const connections = await prisma.whatsAppConnection.findMany({
    where: {
      tenantId: followUp.tenantId,
      status: 'ACTIVE',
      OR: [{ tokenExpiresAt: null }, { tokenExpiresAt: { gt: now } }],
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, phoneNumberId: true, businessAccountId: true, accessTokenEncrypted: true },
  });
  if (connections.length === 0) {
    return wait('SEM_CONEXAO_ATIVA');
  }

  // Gate 3: telefone wa_id válido (número sem DDI poderia alcançar OUTRO
  // número no mundo — veredicto terminal do destinatário).
  const to = followUp.contact.phone ? normalizePhoneDigits(followUp.contact.phone) : null;
  if (!to || !VALID_WA_ID.test(to)) {
    await prisma.followUp.updateMany({
      where: { id: followUpId, status: 'SENDING' },
      data: { status: 'FAILED', statusError: 'TELEFONE_INVALIDO' },
    });
    await markDecisionFailed(followUp.decisionId);
    return { status: 'WAITING', reason: 'TELEFONE_INVALIDO' };
  }

  // Gate 4: opt-out re-checado na hora H (janela entre enfileirar e enviar).
  if (await isWhatsAppOptedOut(followUp.tenantId, to)) {
    await prisma.followUp.updateMany({
      where: { id: followUpId, status: 'SENDING' },
      data: { status: 'FAILED', statusError: 'OPTED_OUT' },
    });
    await markDecisionFailed(followUp.decisionId);
    return { status: 'WAITING', reason: 'OPTED_OUT' };
  }

  // Gate 5: janela de 24h (sem template) — fora → APPROVED aguardando
  // nova interação (o sweep re-tenta; nova mensagem do cliente reabre).
  if (!followUp.templateName) {
    const windowMap = await loadWindowMap(followUp.tenantId, [followUp.contactId], now);
    if (!windowMap.has(followUp.contactId)) {
      return wait('FORA_DA_JANELA_24H');
    }
  }

  // Gate 6: template → pré-validação fail-closed na Meta (mesmo contrato
  // das campanhas: APPROVED + MARKETING + idioma + 1 body com {{1}}).
  const authSecret = process.env.AUTH_SECRET;
  let sendConnections: ConnectionCandidate[] = connections;
  if (followUp.templateName) {
    const expectedLanguage = followUp.templateLanguage ?? 'pt_BR';
    const usable: ConnectionCandidate[] = [];
    let validatedCount = 0;
    let brokenCount = 0;
    let tokenCount = 0;
    let invalidReason =
      'não encontrado na conta WhatsApp Business (nome e idioma precisam casar exatamente com a Meta).';
    for (const candidate of connections) {
      const accessToken = authSecret
        ? decryptSecret(candidate.accessTokenEncrypted, authSecret)
        : null;
      if (!accessToken) continue;
      tokenCount++;
      let templates;
      try {
        templates = await getMessageTemplates(candidate.businessAccountId, accessToken);
      } catch (error) {
        if (error instanceof WhatsAppGraphApiError && isDefinitiveConnectionError(error)) {
          brokenCount++;
          continue;
        }
        if (error instanceof WhatsAppGraphApiError) continue;
        throw error;
      }
      validatedCount++;
      const match = templates.find(
        (template) =>
          template.name === followUp.templateName && template.language === expectedLanguage,
      );
      const validation = validateMarketingTemplate(match);
      if (validation.ok) usable.push(candidate);
      else invalidReason = validation.reason;
    }
    if (usable.length === 0) {
      if (tokenCount > 0 && brokenCount === tokenCount) return wait('WABA_INVALIDO');
      if (validatedCount > 0) return wait('TEMPLATE_INVALIDO', invalidReason);
      return wait('SEM_CONEXAO_ATIVA');
    }
    sendConnections = usable;
  }

  // Envio: texto simples ou template, com fallback entre conexões para os
  // codes POR DESTINATÁRIO (131030/131048/131026 — a lista de permitidos é
  // por número). 131050 = opt-out nativo da Meta → registra e termina.
  let messageId: string | null = null;
  let sentConnection: ConnectionCandidate | null = null;
  for (const candidate of sendConnections) {
    const accessToken = authSecret
      ? decryptSecret(candidate.accessTokenEncrypted, authSecret)
      : null;
    if (!accessToken) continue;
    try {
      const sent = followUp.templateName
        ? await sendWhatsAppTemplateMessage({
            accessToken,
            phoneNumberId: candidate.phoneNumberId,
            to,
            templateName: followUp.templateName,
            languageCode: followUp.templateLanguage ?? 'pt_BR',
            bodyText: followUp.message,
          })
        : await sendWhatsAppTextMessage({
            accessToken,
            phoneNumberId: candidate.phoneNumberId,
            to,
            body: followUp.message,
          });
      messageId = sent.messageId;
      sentConnection = candidate;
      break;
    } catch (error) {
      if (!(error instanceof WhatsAppGraphApiError)) throw error;
      if (error.code === 131030 || error.code === 131048 || error.code === 131026) continue;
      if (error.code === 131050) {
        await registerWhatsAppOptOut(followUp.tenantId, to);
        await prisma.followUp.updateMany({
          where: { id: followUpId, status: 'SENDING' },
          data: { status: 'FAILED', statusError: 'OPTED_OUT' },
        });
        await markDecisionFailed(followUp.decisionId);
        return { status: 'WAITING', reason: 'OPTED_OUT' };
      }
      if (error.code === 131021) {
        await prisma.followUp.updateMany({
          where: { id: followUpId, status: 'SENDING' },
          data: { status: 'FAILED', statusError: 'TELEFONE_INVALIDO' },
        });
        await markDecisionFailed(followUp.decisionId);
        return { status: 'WAITING', reason: 'TELEFONE_INVALIDO' };
      }
      throw error; // 429/5xx/rede/401 → retry BullMQ
    }
  }

  if (!messageId || !sentConnection) {
    return wait('SEM_CONEXAO_DISPONIVEL');
  }

  // Daqui em diante NADA relança (retry reenviaria a mensagem).
  try {
    const conversation = await getOrCreateOpenConversation(
      followUp.tenantId,
      followUp.contactId,
      sentConnection.id,
    );
    await appendMessageAndTouch({
      conversationId: conversation.id,
      direction: 'OUTBOUND',
      body: followUp.message,
      preview: previewFromBody(followUp.message),
      status: 'OPEN',
      externalId: messageId,
      preserveUnread: true,
    });
    await publishConversationEvent({
      tenantId: followUp.tenantId,
      conversationId: conversation.id,
      type: 'message',
    });
  } catch (error) {
    console.warn('[commercial] falha ao persistir envio do follow-up:', error);
  }

  const sentAt = new Date();
  const decisionUpdate =
    followUp.decisionId === null
      ? []
      : [
          prisma.aiDecision.updateMany({
            where: { id: followUp.decisionId, status: 'APPROVED' },
            data: { status: 'EXECUTED' },
          }),
        ];
  await prisma.$transaction([
    prisma.followUp.updateMany({
      where: { id: followUpId, status: 'SENDING' },
      data: { status: 'SENT', sentAt, messageId, statusError: null },
    }),
    ...decisionUpdate,
  ]);

  return { status: 'SENT' };
}

async function markDecisionFailed(decisionId: string | null): Promise<void> {
  if (!decisionId) return;
  await prisma.aiDecision.updateMany({
    where: { id: decisionId },
    data: { status: 'FAILED' },
  });
}

/** Tentativas esgotadas (chamado pelo processador): FAILED + FALHA_INTERNA. */
export async function failFollowUpExhausted(followUpId: string): Promise<void> {
  await prisma.$transaction([
    prisma.followUp.updateMany({
      where: { id: followUpId, status: 'SENDING' },
      data: { status: 'FAILED', statusError: 'FALHA_INTERNA' },
    }),
  ]);
  const followUp = await prisma.followUp.findUnique({
    where: { id: followUpId },
    select: { decisionId: true },
  });
  await markDecisionFailed(followUp?.decisionId ?? null);
}
