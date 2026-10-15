// ─── Persistência das conversas do WhatsApp (Fase 4) ─────────────
// Sem server-only/next/*: importado pela rota do webhook E pelo worker
// de respostas. Toda escrita é escopada por tenantId do servidor —
// nunca de parâmetro do client (anti-IDOR, spec §12).

import { prisma } from '@smartatende/database';

/**
 * Contato por telefone — upsert pela chave única (tenantId, phone).
 * Lead por padrão; nome vazio cai para o próprio wa_id (nunca um
 * contato anônimo). Contato existente mantém o nome já definido.
 */
export async function upsertContactByPhone(
  tenantId: string,
  phone: string,
  name: string,
): Promise<{ id: string }> {
  const contact = await prisma.contact.upsert({
    where: { tenantId_phone: { tenantId, phone } },
    create: { tenantId, phone, name: name.trim() || phone, type: 'LEAD' },
    update: {},
    select: { id: true },
  });
  return contact;
}

/** Status de conversa — espelho do enum Prisma (unions literais locais,
 * padrão do projeto: o pacote @smartatende/database não exporta tipos). */
export type ConversationStatusValue =
  'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE';

/**
 * Conversa aberta do contato — reusa a OPEN/UNREAD/AWAITING_HUMAN/HUMAN_ACTIVE
 * mais recente (uma nova mensagem não abre N conversas do mesmo contato nem
 * perde o estado de "aguardando humano" ou "atendimento humano em curso");
 * senão cria (OPEN). HUMAN_ACTIVE na lista é crítico: sem ele, inbound novo
 * em conversa com humano abriria conversa NOVA e a IA responderia lá —
 * furando o bloqueio dos 60 minutos. Retorna também o status para o caller
 * preservar o estado na escrita do INBOUND.
 *
 * `connectionId` / `evolutionInstanceId` (opcionais — só o webhook tem):
 * grava o CANAL na criação e atualiza na reutilização quando o cliente
 * escreve de outro número do mesmo tenant. Regra "última escrita vence":
 * mensagem nova pela Meta grava connectionId e limpa evolutionInstanceId;
 * mensagem nova pela Evolution grava evolutionInstanceId e limpa
 * connectionId. É a fonte da resposta (humana e da IA) sair do MESMO
 * número que o cliente usou.
 */
export async function getOrCreateOpenConversation(
  tenantId: string,
  contactId: string,
  connectionId?: string,
  evolutionInstanceId?: string,
): Promise<{ id: string; status: ConversationStatusValue }> {
  const existing = await prisma.conversation.findFirst({
    // deletedAt: null — conversa apagada no painel NÃO revive: inbound
    // novo do cliente abre uma conversa nova.
    where: {
      tenantId,
      contactId,
      status: { in: ['OPEN', 'UNREAD', 'AWAITING_HUMAN', 'HUMAN_ACTIVE'] },
      deletedAt: null,
    },
    orderBy: { lastMessageAt: 'desc' },
    select: { id: true, status: true, connectionId: true, evolutionInstanceId: true },
  });
  if (existing) {
    if (connectionId) {
      if (existing.connectionId !== connectionId || existing.evolutionInstanceId !== null) {
        await prisma.conversation.update({
          where: { id: existing.id },
          data: { connectionId, evolutionInstanceId: null },
        });
      }
    } else if (evolutionInstanceId) {
      if (existing.evolutionInstanceId !== evolutionInstanceId || existing.connectionId !== null) {
        await prisma.conversation.update({
          where: { id: existing.id },
          data: { evolutionInstanceId, connectionId: null },
        });
      }
    }
    return { id: existing.id, status: existing.status };
  }

  const created = await prisma.conversation.create({
    data: {
      tenantId,
      contactId,
      ...(connectionId ? { connectionId } : evolutionInstanceId ? { evolutionInstanceId } : {}),
    },
    select: { id: true, status: true },
  });
  return created;
}

export type AppendMessageInput = {
  conversationId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  body: string;
  /** Preview desnormalizado (Conversation.lastMessagePreview). */
  preview: string;
  status: ConversationStatusValue;
  /** Id na Meta — idempotência de linha; ausente em OUTBOUND sem retorno. */
  externalId?: string;
  /** Timestamp da última mensagem do HUMANO (regra dos 60 minutos). Só a
   * rota do painel escreve — gravado na MESMA transação do status
   * HUMAN_ACTIVE (nunca os dois separados: janela entre writes seria
   * um HUMAN_ACTIVE sem timestamp, que a IA trata como "nunca expira"). */
  lastHumanMessageAt?: Date;
  /** OUTBOUND automático (resposta da IA): responder NÃO é ler. Se a
   * conversa ainda está UNREAD, mantém UNREAD — o sino só limpa quando
   * o humano abre a conversa (markConversationRead) ou o sino
   * (markAllUnreadConversationsRead). O estado é lido DENTRO da
   * transação: corrida com a leitura do humano é decidida pelo último
   * write (quem escrever depois prevalece). */
  preserveUnread?: boolean;
};

/**
 * Grava a mensagem e toca a conversa (preview + lastMessageAt + status)
 * em UMA transação — a lista do painel e o sino do polling leem o
 * estado desnormalizado sem join. Retorna o id da Message criada (o
 * job da fila de respostas referencia a linha, não o id da Meta).
 */
export async function appendMessageAndTouch(
  input: AppendMessageInput,
): Promise<{ messageId: string }> {
  return prisma.$transaction(async (tx) => {
    const message = await tx.message.create({
      data: {
        conversationId: input.conversationId,
        direction: input.direction,
        body: input.body,
        ...(input.externalId ? { externalId: input.externalId } : {}),
      },
      select: { id: true },
    });
    // Leitura na transação (preserveUnread): se o humano leu ANTES deste
    // write, o status já é OPEN e o OPEN prevalece — o sino não "volta"
    // a notificar uma conversa recém-lida. A extensão também preserva
    // AWAITING_HUMAN/HUMAN_ACTIVE: OUTBOUND automático (ex.: campanha) em
    // conversa aguardando/atendida por humano NUNCA acorda a IA nem
    // apaga o timestamp dos 60 minutos.
    const current = input.preserveUnread
      ? await tx.conversation.findUnique({
          where: { id: input.conversationId },
          select: { status: true },
        })
      : null;
    const preserved =
      current !== null &&
      (current.status === 'UNREAD' ||
        current.status === 'AWAITING_HUMAN' ||
        current.status === 'HUMAN_ACTIVE');
    await tx.conversation.update({
      where: { id: input.conversationId },
      data: {
        status: preserved ? current.status : input.status,
        lastMessagePreview: input.preview,
        lastMessageAt: new Date(),
        ...(input.lastHumanMessageAt ? { lastHumanMessageAt: input.lastHumanMessageAt } : {}),
      },
    });
    return { messageId: message.id };
  });
}

export type RecentMessageItem = {
  direction: 'INBOUND' | 'OUTBOUND';
  body: string;
  createdAt: Date;
};

/**
 * Últimas mensagens da conversa em ordem cronológica (mais antiga
 * primeiro) — histórico compacto para o contexto da IA. Mensagens
 * apagadas pelo painel (soft delete) saem do contexto; mensagens
 * EDITADAS entram com o corpo novo (o histórico é lido ao vivo).
 */
export async function getRecentConversationMessages(
  conversationId: string,
  limit = 10,
): Promise<RecentMessageItem[]> {
  const messages = await prisma.message.findMany({
    where: { conversationId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: { direction: true, body: true, createdAt: true },
  });
  return messages.reverse();
}

/**
 * Já houve resposta automática DEPOIS desta mensagem? Guarda contra
 * envio duplo no caminho fila + fallback síncrono (a mesma mensagem
 * pode gerar job E chamada direta quando o Redis está lento/fora).
 */
export async function hasOutboundAfter(conversationId: string, after: Date): Promise<boolean> {
  const outbound = await prisma.message.findFirst({
    where: { conversationId, direction: 'OUTBOUND', createdAt: { gt: after } },
    select: { id: true },
  });
  return outbound !== null;
}

/**
 * Marca a conversa como lida ao abrir no painel — UNREAD → OPEN apenas.
 * NUNCA mexe em AWAITING_HUMAN (pedido de humano persiste),
 * HUMAN_ACTIVE (atendimento humano em curso — IA bloqueada), RESOLVED,
 * OPEN ou em conversa deletada. updateMany condicional = atômico; corrida
 * com mensagem inbound nova é resolvida pelo where (a nova prevalece).
 * Retorna true se a transição aconteceu (o caller decide o refresh).
 */
export async function markConversationRead(
  tenantId: string,
  conversationId: string,
): Promise<boolean> {
  const updated = await prisma.conversation.updateMany({
    where: { id: conversationId, tenantId, deletedAt: null, status: 'UNREAD' },
    data: { status: 'OPEN' },
  });
  return updated.count > 0;
}

/**
 * Marca TODAS as conversas não lidas do tenant como lidas — usada ao
 * ABRIR o sino de notificações (visualizar a lista = ler). Mesmo contrato
 * de markConversationRead: só UNREAD → OPEN; AWAITING_HUMAN (pedido de
 * humano persiste), HUMAN_ACTIVE (atendimento humano em curso),
 * RESOLVED, OPEN e deletadas ficam intocadas.
 * updateMany condicional = atômico; corrida com mensagem inbound nova é
 * resolvida pelo where (a nova prevalece). Retorna o count da transição.
 */
export async function markAllUnreadConversationsRead(tenantId: string): Promise<number> {
  const updated = await prisma.conversation.updateMany({
    where: { tenantId, deletedAt: null, status: 'UNREAD' },
    data: { status: 'OPEN' },
  });
  return updated.count;
}

export type AiSendBlockReason =
  'missing' | 'deleted' | 'awaiting-human' | 'human-active' | 'resolved';

/**
 * Última verificação ANTES do envio automático no Graph (spec §19 —
 * corrida IA × humano): o LLM pode levar segundos e, nesse intervalo,
 * o humano pode responder/assumir a conversa no painel. Só OPEN/UNREAD
 * (não deletada) permite o envio. A leitura não é atômica com o envio —
 * janela mínima aceita e documentada (bloquear com lock de banco ao
 * longo de uma chamada de rede seria pior).
 */
export async function checkAiSendAllowed(
  tenantId: string,
  conversationId: string,
): Promise<{ ok: true } | { ok: false; reason: AiSendBlockReason }> {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { tenantId: true, status: true, deletedAt: true },
  });
  if (!conversation || conversation.tenantId !== tenantId) return { ok: false, reason: 'missing' };
  if (conversation.deletedAt !== null) return { ok: false, reason: 'deleted' };
  if (conversation.status === 'AWAITING_HUMAN') return { ok: false, reason: 'awaiting-human' };
  if (conversation.status === 'HUMAN_ACTIVE') return { ok: false, reason: 'human-active' };
  if (conversation.status === 'RESOLVED') return { ok: false, reason: 'resolved' };
  return { ok: true };
}
