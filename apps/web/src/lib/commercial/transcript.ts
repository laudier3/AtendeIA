// ─── Transcrição de conversas de um contato (compartilhada) ─────────
// Qualificação e follow-up leem o MESMO histórico: últimas mensagens não
// apagadas de TODAS as conversas do contato, em ordem cronológica, com
// direção prefixada. Worker-safe (sem server-only/next/*).

import { prisma } from '@smartatende/database';

export type ContactTranscript = {
  /** Texto cronológico "Cliente: …" / "Empresa: …" (cortado por chars). */
  transcript: string;
  /** Ids das mensagens incluídas (evidências permitidas para o LLM). */
  messageIds: string[];
  /** Total de mensagens não apagadas do contato. */
  messageCount: number;
  /** Última atividade (mensagem mais recente) — null quando nunca falou. */
  lastActivityAt: Date | null;
};

const MAX_MESSAGES = 40;
const MAX_CHARS = 8000;

/** Coleta o histórico do contato (tenant-scoped — anti-IDOR por construção). */
export async function collectContactTranscript(
  tenantId: string,
  contactId: string,
): Promise<ContactTranscript> {
  const conversations = await prisma.conversation.findMany({
    where: { tenantId, contactId, deletedAt: null },
    select: {
      messages: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: MAX_MESSAGES,
        select: { id: true, direction: true, body: true, createdAt: true },
      },
    },
  });

  const all = conversations
    .flatMap((conversation) => conversation.messages)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, MAX_MESSAGES)
    .reverse();

  const lines = all.map(
    (message) => `${message.direction === 'INBOUND' ? 'Cliente' : 'Empresa'}: ${message.body}`,
  );

  return {
    transcript: lines.join('\n').slice(-MAX_CHARS),
    messageIds: all.map((message) => message.id),
    messageCount: all.length,
    lastActivityAt: all.length > 0 ? (all[all.length - 1]?.createdAt ?? null) : null,
  };
}
