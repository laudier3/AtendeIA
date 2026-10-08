import 'server-only';

import { cache } from 'react';
import { prisma } from '@smartatende/database';

/**
 * Persistência do chat de IA do painel (Fase 3). Toda conversa/mensagem é
 * escopada por tenantId + userId da sessão — um ID de conversa de outro
 * tenant nunca lê nem escreve nada (anti-IDOR, spec §12).
 */

// Agente + uso de IA vivem em agent-store.ts (sem server-only — o worker
// de respostas do WhatsApp também importa de lá); aqui só re-exporta.
export {
  getOrCreateDefaultAgent,
  logAiUsage,
  normalizeResponseLength,
  type TenantAgent,
} from './agent-store';

export type ChatConversationItem = {
  id: string;
  title: string | null;
  lastMessageAt: Date;
};

export type ChatMessageItem = {
  id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  createdAt: Date;
};

/**
 * Conversa por ID do client OU nova conversa. ID desconhecido/estrangeiro
 * nunca vaza: tratamos como conversa nova (o owner só vê as próprias).
 */
export async function getOrCreateChatConversation(
  tenantId: string,
  userId: string,
  conversationId: string | null,
  titleFromFirstMessage?: string,
): Promise<ChatConversationItem> {
  if (conversationId) {
    const existing = await prisma.aiChatConversation.findFirst({
      where: { id: conversationId, tenantId, userId },
      select: { id: true, title: true, lastMessageAt: true },
    });
    if (existing) return existing;
  }

  return prisma.aiChatConversation.create({
    data: {
      tenantId,
      userId,
      title: titleFromFirstMessage?.trim().slice(0, 60) || null,
    },
    select: { id: true, title: true, lastMessageAt: true },
  });
}

/** Conversas do usuário no tenant, mais recentes primeiro. */
export const listChatConversations = cache(
  async (tenantId: string, userId: string): Promise<ChatConversationItem[]> =>
    prisma.aiChatConversation.findMany({
      where: { tenantId, userId },
      orderBy: { lastMessageAt: 'desc' },
      select: { id: true, title: true, lastMessageAt: true },
    }),
);

/**
 * Mensagens de UMA conversa — null se a conversa não existir ou não for
 * do tenant+usuário (isolamento: nunca mensagens de outro tenant).
 */
export const listChatMessages = cache(
  async (
    tenantId: string,
    userId: string,
    conversationId: string,
  ): Promise<ChatMessageItem[] | null> => {
    const conversation = await prisma.aiChatConversation.findFirst({
      where: { id: conversationId, tenantId, userId },
      select: { id: true },
    });
    if (!conversation) return null;

    return prisma.aiChatMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, role: true, content: true, createdAt: true },
    });
  },
);

/**
 * Grava a pergunta do usuário + a resposta do assistente e atualiza
 * `lastMessageAt`. Retorna null (SEM escrever) se a conversa não for do
 * tenant+usuário.
 */
export async function appendChatMessages(
  tenantId: string,
  userId: string,
  conversationId: string,
  userContent: string,
  assistantContent: string,
): Promise<boolean> {
  const conversation = await prisma.aiChatConversation.findFirst({
    where: { id: conversationId, tenantId, userId },
    select: { id: true },
  });
  if (!conversation) return false;

  await prisma.$transaction([
    prisma.aiChatMessage.create({
      data: { conversationId, role: 'USER', content: userContent },
    }),
    prisma.aiChatMessage.create({
      data: { conversationId, role: 'ASSISTANT', content: assistantContent },
    }),
    prisma.aiChatConversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date() },
    }),
  ]);
  return true;
}
