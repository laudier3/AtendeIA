// ─── Núcleo da resposta automática do WhatsApp (Fase 4 + Fase 6) ──
// Worker-safe (sem server-only/next/*): importado pelo bundle do worker E
// pelo fallback síncrono da rota do webhook. Espelha `processEmailLog`:
// skips retornam `{ id: 'skip:<motivo>' }`, falhas retryáveis LANÇAM (o
// BullMQ agenda o retry) e nada relança DEPOIS do envio no Graph (retry
// reenviaria a mensagem — a janela envio→persistência é aceita, como no
// e-mail).
//
// Fase 6 — ordem do pipeline (todos os caminhos compartilham o mesmo
// envio+persistência via sendReplyAndPersist):
//   gates de conexão/assinatura/token → validação conversa+inbound →
//   opt-out keyword (ANTES dos gates de estado — política Meta: PARE/
//   SAIR/STOP vale mesmo com a conversa em mãos humanas ou apagada) →
//   skip AWAITING_HUMAN/HUMAN_ACTIVE (60min) → dedupe já-respondida →
//   handoff keyword → comando → rate limit (só IA) → memória → IA com
//   tools → envio (+handoff LLM)
// O envio é protegido por checkAiSendAllowed imediatamente antes do
// Graph (spec §19): estado da conversa mudou durante o LLM → nada sai.

import { prisma } from '@smartatende/database';

import { runAgentTurn, type AgentTurnResult } from '@/lib/ai/agent-core';
import { resolveTenantCommand } from '@/lib/ai/agent-commands';
import { getOrCreateDefaultAgent, logAiUsage, normalizeResponseLength } from '@/lib/ai/agent-store';
import { buildAgentToolSet, hasAgentKnowledge } from '@/lib/ai/agent-tools';
import {
  buildMemoryBlock,
  parsePreferences,
  updateContactMemoryFromMessage,
} from '@/lib/ai/contact-memory';
import {
  checkWhatsAppReplyRateLimit,
  enforceFixedWindowRateLimit,
  FixedWindowRateLimitError,
} from '@/lib/rate-limit-service';
import {
  WHATSAPP_REPLY_RATE_LIMIT,
  WHATSAPP_REPLY_WINDOW_SECONDS,
  whatsappReplyRateLimitKey,
} from '@/lib/rate-limit-core';
import { tenantHasActiveSubscription } from '@/lib/subscription-core';
import { decryptSecret } from '@/lib/whatsapp/crypto';
import {
  appendMessageAndTouch,
  checkAiSendAllowed,
  getRecentConversationMessages,
  hasOutboundAfter,
} from '@/lib/whatsapp/conversation-core';
import { sendWhatsAppTextMessage } from '@/lib/whatsapp/graph';
import {
  DEFAULT_HANDOFF_MESSAGE,
  detectHandoffRequest,
  detectResumeAiRequest,
  markConversationAwaitingHuman,
  resumeConversationFromAwaitingHuman,
  resumeConversationFromHumanActive,
  resumeConversationFromHumanActiveIfExpired,
} from '@/lib/whatsapp/handoff-core';
import { previewFromBody } from '@/lib/whatsapp/inbound-core';
import {
  detectOptOutRequest,
  MARKETING_OPT_OUT_REPLY,
  registerWhatsAppOptOut,
} from '@/lib/whatsapp/marketing-opt-out';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';
import type { WhatsAppReplyJobData } from '@/lib/whatsapp/reply-queue';

export type WhatsAppReplyDeps = {
  /** Limite de respostas por conexão na janela (teste injeta baixo). */
  replyLimit?: number;
  replyWindowSeconds?: number;
};

/** Job mínimo aceito: BullMQ Job e o objeto do fallback síncrono servem. */
export type WhatsAppReplyJobInput = { data: WhatsAppReplyJobData };

/**
 * Política padrão (30/10min por conexão) ou janela injetada pelo teste —
 * ambas passam pelo mesmo caminho de janela fixa com fallback em memória.
 */
async function enforceReplyRateLimit(connectionId: string, deps: WhatsAppReplyDeps): Promise<void> {
  if (deps.replyLimit !== undefined || deps.replyWindowSeconds !== undefined) {
    await enforceFixedWindowRateLimit(
      whatsappReplyRateLimitKey(connectionId),
      deps.replyLimit ?? WHATSAPP_REPLY_RATE_LIMIT,
      deps.replyWindowSeconds ?? WHATSAPP_REPLY_WINDOW_SECONDS,
    );
  } else {
    await checkWhatsAppReplyRateLimit(connectionId);
  }
}

type SendReplyInput = {
  accessToken: string;
  phoneNumberId: string;
  to: string;
  tenantId: string;
  conversationId: string;
  body: string;
  /** OPEN quando a conversa NÃO está UNREAD. Responder não é ler: a
   * persistência usa preserveUnread e mantém UNREAD até o humano abrir
   * (o sino notifica a mensagem nova do cliente, não some com a resposta
   * da IA). A transição AWAITING_HUMAN (handoff) é de
   * markConversationAwaitingHuman, DEPOIS do envio — retry seguro. */
  status: 'OPEN';
  /** Só a confirmação de OPT-OUT usa: é resposta OBRIGATÓRIA de política
   * (determinística, sem LLM) e precisa sair mesmo com a conversa em mãos
   * humanas — nunca disputa o atendimento, só acusa o descadastro. */
  bypassAiGuard?: boolean;
};

/**
 * Envio real no Graph + persistência do OUTBOUND — o caminho único de
 * todos os fluxos (comando, handoff, IA). Daqui em diante NADA relança
 * (retry reenviaria a mensagem): falha de persistência não invalida o
 * envio. Retorna o id da Meta para log/retorno — ou o literal
 * `skip:ai-blocked` quando a conversa mudou de estado durante o
 * processamento (corrida IA × humano, spec §19: re-check imediatamente
 * antes do Graph; a janela leitura→envio não é atômica por design —
 * travar o banco ao longo de uma chamada de rede seria pior).
 */
async function sendReplyAndPersist(input: SendReplyInput): Promise<string> {
  // Última verificação ANTES do envio: se o humano assumiu/respondeu (ou
  // a conversa foi apagada) enquanto o turno era processado, NADA sai —
  // a IA não disputa a conversa com o atendente.
  const allowed = input.bypassAiGuard
    ? ({ ok: true } as const)
    : await checkAiSendAllowed(input.tenantId, input.conversationId);
  if (!allowed.ok) {
    try {
      await prisma.auditLog.create({
        data: {
          action: 'ai.blocked',
          tenantId: input.tenantId,
          metadata: { conversationId: input.conversationId, reason: allowed.reason },
        },
      });
    } catch (error) {
      console.warn('[whatsapp] falha ao auditar bloqueio da IA:', error);
    }
    return 'skip:ai-blocked';
  }

  const sent = await sendWhatsAppTextMessage({
    accessToken: input.accessToken,
    phoneNumberId: input.phoneNumberId,
    to: input.to,
    body: input.body,
  });

  try {
    await appendMessageAndTouch({
      conversationId: input.conversationId,
      direction: 'OUTBOUND',
      body: input.body,
      preview: previewFromBody(input.body),
      status: input.status,
      externalId: sent.messageId,
      preserveUnread: true,
    });
    // Tempo real do painel: a linha OUTBOUND já está no banco — o refetch
    // do client a encontra. Persistência falhou → não publica (sem novidade).
    await publishConversationEvent({
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      type: 'message',
    });
  } catch (error) {
    console.error('[whatsapp] falha ao persistir resposta enviada:', error);
  }

  return sent.messageId;
}

/**
 * Uso do LLM sob o OWNER do tenant (AIUsage.userId é obrigatório). Só
 * registra quando o modelo realmente respondeu (degradado = sem). Falha
 * de registro é aviso, nunca erro do turno.
 */
async function logUsageIfReal(
  tenantId: string,
  conversationId: string,
  result: AgentTurnResult,
): Promise<void> {
  if (!result.model || !result.usage) return;

  const owner = await prisma.userTenant.findFirst({
    where: { tenantId, role: 'OWNER' },
    select: { userId: true },
  });
  if (owner) {
    try {
      await logAiUsage({
        tenantId,
        userId: owner.userId,
        conversationId,
        model: result.model,
        promptTokens: result.usage.promptTokens,
        completionTokens: result.usage.completionTokens,
      });
    } catch (error) {
      console.warn('[whatsapp] falha ao registrar uso da IA:', error);
    }
  } else {
    console.warn(`[whatsapp] tenant ${tenantId} sem OWNER — uso de IA não registrado.`);
  }
}

/**
 * Processa UMA mensagem inbound: valida conexão/assinatura/token/conversa
 * (falha-fechada), resolve camada determinística (handoff keyword e
 * comandos) e gera a resposta com o agente do tenant (DeepSeek com tools
 * por tenant e fallback honesto), enviando via Graph API.
 */
export async function processWhatsAppReply(
  job: WhatsAppReplyJobInput,
  deps: WhatsAppReplyDeps = {},
): Promise<{ id: string }> {
  const { connectionId, conversationId, inboundMessageId } = job.data;

  // 1. Conexão: inexistente → erro retryável (corrida com o webhook);
  //    ≠ ACTIVE → skip silencioso.
  const connection = await prisma.whatsAppConnection.findUnique({
    where: { id: connectionId },
    include: { tenant: { select: { name: true } } },
  });
  if (!connection) {
    throw new Error('Conexão WhatsApp não encontrada para a resposta automática.');
  }
  if (connection.status !== 'ACTIVE') return { id: 'skip:connection' };

  // Token expirado na Meta (debug_token, Fase 9): a IA para de responder
  // em vez de falhar silenciosa no envio — o painel pede reconexão.
  // null = sem data conhecida (tokens que não expiram ou app sem creds).
  if (connection.tokenExpiresAt !== null && connection.tokenExpiresAt.getTime() <= Date.now()) {
    console.warn(`[whatsapp] token expirado — resposta pulada (conexão ${connectionId}).`);
    return { id: 'skip:token-expired' };
  }

  // 2. A IA só atende tenant com assinatura ativa.
  if (!(await tenantHasActiveSubscription(connection.tenantId))) {
    return { id: 'skip:subscription' };
  }

  // 3. Token encriptado → decrypt falha-fechada (nunca envia sem token).
  const authSecret = process.env.AUTH_SECRET;
  const accessToken = authSecret
    ? decryptSecret(connection.accessTokenEncrypted, authSecret)
    : null;
  if (!accessToken) return { id: 'skip:token' };

  // 4. Conversa do MESMO tenant da conexão (anti-IDOR) com o contato
  //    (memória fica em Contact.preferences — lida com parser defensivo).
  //    Deletada no painel → skip:deleted: job em voo não envia para uma
  //    conversa que o usuário apagou (inbound novo abre conversa nova).
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      contact: { select: { phone: true, id: true, name: true, preferences: true } },
    },
  });
  if (!conversation || conversation.tenantId !== connection.tenantId) {
    return { id: 'skip:conversation' };
  }

  // 5. Mensagem inbound deste job (existe, é desta conversa e é INBOUND).
  const inbound = await prisma.message.findUnique({
    where: { id: inboundMessageId },
    select: { conversationId: true, direction: true, createdAt: true, body: true },
  });
  if (!inbound || inbound.conversationId !== conversationId || inbound.direction !== 'INBOUND') {
    return { id: 'skip:inbound' };
  }

  const to = conversation.contact.phone;
  if (!to) return { id: 'skip:contact' };

  // 5b. Opt-out de marketing (Fase 9 + auditoria): PARE/SAIR/STOP em texto
  //     curto remove o contato das campanhas NA HORA — política da Meta.
  //     PRIORIDADE MÁXIMA: roda ANTES dos gates de estado da conversa e
  //     do guard de "já respondida" — cliente em atendimento humano (ou
  //     em conversa apagada) que pede para sair TEM que ser registrado;
  //     o fluxo anterior pulava HUMAN_ACTIVE/AWAITING_HUMAN e o opt-out
  //     ficava perdido (falha de conformidade com a política da Meta).
  if (detectOptOutRequest(inbound.body)) {
    await registerWhatsAppOptOut(connection.tenantId, to);
    if (conversation.deletedAt !== null) {
      // Conversa apagada: o crítico é o REGISTRO do opt-out (feito acima);
      // não há conversa visível para a confirmação — nada a responder.
      return { id: 'skip:deleted' };
    }
    const sentId = await sendReplyAndPersist({
      accessToken,
      phoneNumberId: connection.phoneNumberId,
      to,
      tenantId: connection.tenantId,
      conversationId,
      body: MARKETING_OPT_OUT_REPLY,
      status: 'OPEN',
      bypassAiGuard: true,
    });
    return { id: sentId };
  }

  if (conversation.deletedAt !== null) {
    return { id: 'skip:deleted' };
  }

  // 6. Conversa aguardando humano: IA pausada — a não ser que o cliente
  //    peça EXPLICITAMENTE para voltar para a IA (reabre a conversa e o
  //    pipeline segue: a IA responde a própria mensagem). Falha ao
  //    reativar mantém a pausa (o retry da fila tenta de novo).
  if (conversation.status === 'AWAITING_HUMAN') {
    if (!detectResumeAiRequest(inbound.body)) {
      return { id: 'skip:awaiting-human' };
    }
    try {
      await resumeConversationFromAwaitingHuman(connection.tenantId, conversationId);
    } catch (error) {
      console.warn('[whatsapp] falha ao reativar IA da conversa:', error);
      return { id: 'skip:awaiting-human' };
    }
  }

  // 6b. Conversa em atendimento humano (o HUMANO respondeu): a IA fica
  //     COMPLETAMENTE silenciosa (spec §15/§16). Reassume só quando:
  //     (a) o cliente pede EXPLICITAMENTE para voltar para a IA (mesma
  //     keyword do AWAITING_HUMAN — intenção claramente configurada);
  //     (b) passaram 60 minutos desde a última mensagem humana (checado
  //     no BACKEND, no worker — nenhum timer de navegador envolvido).
  //     Fora desses casos: skip — o cliente continua com o humano.
  if (conversation.status === 'HUMAN_ACTIVE') {
    if (detectResumeAiRequest(inbound.body)) {
      try {
        await resumeConversationFromHumanActive(connection.tenantId, conversationId, 'keyword');
      } catch (error) {
        console.warn('[whatsapp] falha ao devolver conversa para a IA:', error);
        return { id: 'skip:human-active' };
      }
    } else if (
      !(await resumeConversationFromHumanActiveIfExpired(
        connection.tenantId,
        conversationId,
        conversation.lastHumanMessageAt,
      ))
    ) {
      return { id: 'skip:human-active' };
    }
  }

  // 7. Já respondida DEPOIS desta mensagem? Guarda do caminho fila +
  //    fallback síncrono (a mesma mensagem pode gerar job E chamada).
  if (await hasOutboundAfter(conversationId, inbound.createdAt)) {
    return { id: 'skip:already-answered' };
  }

  // 8. Handoff por keyword (determinístico, ANTES da IA e do rate limit —
  //    o rate limit existe para custo de LLM, não para acolher humano).
  //    Envio falho lança → retry; pós-envio nada relança.
  if (detectHandoffRequest(inbound.body)) {
    // Persiste como OPEN; a transição (e a auditoria) fica com
    // markConversationAwaitingHuman — se o envio falhar e o job retentar,
    // nada mudou de estado ainda. Pós-envio nada relança.
    const sentId = await sendReplyAndPersist({
      accessToken,
      phoneNumberId: connection.phoneNumberId,
      to,
      tenantId: connection.tenantId,
      conversationId,
      body: DEFAULT_HANDOFF_MESSAGE,
      status: 'OPEN',
    });
    // Envio bloqueado pela corrida com o humano → NÃO transiciona (o
    // estado novo prevalece; handoff já atendido/assumido não é perdido).
    if (!sentId.startsWith('skip:')) {
      try {
        await markConversationAwaitingHuman(connection.tenantId, conversationId, 'keyword');
      } catch (error) {
        console.warn('[whatsapp] falha ao marcar conversa aguardando humano:', error);
      }
    }
    return { id: sentId };
  }

  // 10. Comandos (camada determinística pré-IA, sem tokens e sem rate
  //    limit): mensagem em formato de comando nunca chega ao LLM.
  const command = await resolveTenantCommand(connection.tenantId, inbound.body);
  if (command.type !== 'not-command') {
    const sentId = await sendReplyAndPersist({
      accessToken,
      phoneNumberId: connection.phoneNumberId,
      to,
      tenantId: connection.tenantId,
      conversationId,
      body: command.body,
      status: 'OPEN',
    });
    return { id: sentId };
  }

  // 11. Rate limit por conexão — protege SÓ o caminho da IA (um cliente
  //     pode floodar o LLM; comandos/handoff passam antes de propósito).
  try {
    await enforceReplyRateLimit(connectionId, deps);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) return { id: 'skip:rate-limit' };
    throw error;
  }

  // 12. Memória determinística do contato (extração por regex) + bloco
  //     para o prompt. A própria mensagem já aparece na memória do turno
  //     (o update devolve o merge; o snapshot antigo é só fallback).
  //     Melhoria, não contrato — nunca derruba o turno.
  let memoryBlock = '';
  try {
    const updated = await updateContactMemoryFromMessage(conversation.contact.id, inbound.body);
    const preferences = updated ?? parsePreferences(conversation.contact.preferences);
    memoryBlock = buildMemoryBlock(preferences, conversation.contact.name);
  } catch (error) {
    console.warn('[whatsapp] falha ao atualizar memória do contato:', error);
  }

  // 13. Agente do tenant + histórico (INBOUND→user, OUTBOUND→assistant) e
  //     tools SÓ quando o tenant tem dados de negócio configurados. O ctx
  //     liga o agendamento da IA ao contato/conversa desta mensagem.
  const agent = await getOrCreateDefaultAgent(connection.tenantId, connection.tenant.name);
  const recent = await getRecentConversationMessages(conversationId, 10);
  const history = recent.map((message) => ({
    role: message.direction === 'INBOUND' ? ('user' as const) : ('assistant' as const),
    content: message.body,
  }));

  const hasKnowledge = await hasAgentKnowledge(connection.tenantId);
  const tools = hasKnowledge
    ? buildAgentToolSet(connection.tenantId, {
        conversationId,
        contactId: conversation.contact.id,
        contactName: conversation.contact.name,
      })
    : undefined;

  const result = await runAgentTurn({
    agent: { ...agent, responseLength: normalizeResponseLength(agent.responseLength) },
    tenantName: connection.tenant.name,
    history,
    ...(tools ? { tools } : {}),
    ...(memoryBlock ? { memoryBlock } : {}),
    handoff: true,
    companyDataUnavailable: !hasKnowledge,
  });

  // 14. Handoff pedido pelo LLM ([HANDOFF]): texto limpo (ou a mensagem
  //     padrão quando vazio) + transição AWAITING_HUMAN. O uso do LLM é
  //     registrado normalmente — o modelo rodou.
  if (result.handoff) {
    // Mesma ordem do handoff por keyword: envia (OPEN) e só então transiciona
    // + audita — retry do job antes da transição não corrompe o estado.
    const sentId = await sendReplyAndPersist({
      accessToken,
      phoneNumberId: connection.phoneNumberId,
      to,
      tenantId: connection.tenantId,
      conversationId,
      body: result.content || DEFAULT_HANDOFF_MESSAGE,
      status: 'OPEN',
    });
    if (!sentId.startsWith('skip:')) {
      try {
        await markConversationAwaitingHuman(connection.tenantId, conversationId, 'llm');
      } catch (error) {
        console.warn('[whatsapp] falha ao marcar conversa aguardando humano:', error);
      }
    }
    await logUsageIfReal(connection.tenantId, conversationId, result);
    if (!sentId.startsWith('skip:')) {
      await auditAiResponse(connection.tenantId, conversationId, {
        degraded: result.degraded,
        handoff: true,
      });
    }
    return { id: sentId };
  }

  // 15. Caminho normal: resposta da IA enviada e registrada.
  const sentId = await sendReplyAndPersist({
    accessToken,
    phoneNumberId: connection.phoneNumberId,
    to,
    tenantId: connection.tenantId,
    conversationId,
    body: result.content,
    status: 'OPEN',
  });
  await logUsageIfReal(connection.tenantId, conversationId, result);
  if (!sentId.startsWith('skip:')) {
    await auditAiResponse(connection.tenantId, conversationId, { degraded: result.degraded });
  }

  return { id: sentId };
}

/**
 * Auditoria de resposta da IA ENVIADA (spec §22 — evento AI_RESPONSE).
 * Metadata mínimo sem PII: nunca o corpo da mensagem nem tokens.
 * Falha de audit é aviso, nunca erro do turno.
 */
async function auditAiResponse(
  tenantId: string,
  conversationId: string,
  extra: { degraded?: boolean; handoff?: boolean },
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        action: 'ai.response',
        tenantId,
        metadata: { conversationId, ...extra },
      },
    });
  } catch (error) {
    console.warn('[whatsapp] falha ao auditar resposta da IA:', error);
  }
}
