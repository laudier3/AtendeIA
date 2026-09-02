import 'server-only';

import { cache } from 'react';
import { prisma } from '@atendeia/database';

/**
 * Persistência do chat de IA do painel (Fase 3). Toda conversa/mensagem é
 * escopada por tenantId + userId da sessão — um ID de conversa de outro
 * tenant nunca lê nem escreve nada (anti-IDOR, spec §12).
 */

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

/** Consumo de tokens do LLM por tenant (spec §35: medir uso da IA). */
export async function logAiUsage(input: {
  tenantId: string;
  userId: string;
  conversationId: string | null;
  model: string;
  promptTokens: number;
  completionTokens: number;
}): Promise<void> {
  await prisma.aIUsage.create({
    data: {
      tenantId: input.tenantId,
      userId: input.userId,
      conversationId: input.conversationId,
      model: input.model,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
    },
  });
}

export type TenantAgent = {
  name: string;
  personality: string;
  tone: string;
  language: string;
  objective: string;
  model: string | null;
  temperature: number | null;
};

/**
 * Agente ativo do tenant — get-or-create no 1º acesso com um default
 * honesto a partir do nome da empresa (a edição fina chega na Fase 5).
 */
export async function getOrCreateDefaultAgent(
  tenantId: string,
  tenantName: string,
): Promise<TenantAgent> {
  const existing = await prisma.aIAgent.findFirst({
    where: { tenantId, active: true },
    orderBy: { createdAt: 'asc' },
  });
  if (existing) return existing;

  return prisma.aIAgent.create({
    data: {
      tenantId,
      name: `Assistente da ${tenantName}`,
      personality: 'amigável e prestativa',
      tone: 'profissional e acolhedor',
      language: 'pt-BR',
      objective: `Atender clientes e visitantes de ${tenantName}, tirar dúvidas sobre o atendimento e encaminhar para um humano quando necessário.`,
    },
  });
}
