// ─── Edição/apagamento de mensagens pelo painel ───────────────────
// Sem server-only/next/*: testável como unidade/integração, como as
// demais libs de WhatsApp. TODA operação é escopada por tenantId do
// SERVIDOR (mensagem → conversa → tenant): tenant A jamais alcança
// mensagem do tenant B, e o id nunca vem do client para autorização.
//
// Honestidade WhatsApp (spec §13): editar/apagar aqui muda SÓ a
// representação interna — a Cloud API não edita nem apaga mensagem já
// enviada. `externalId` fica intacto (a linha continua sendo a mesma
// mensagem da Meta), o corpo novo vale para o painel/IA, e o apagar é
// soft (deletedAt/deletedById) para auditoria.

import { prisma } from '@smartatende/database';
import { editMessageBodySchema } from '@smartatende/validation';

import { previewFromBody } from './inbound-core';

export type MessageActionReason = 'not-found' | 'inbound' | 'deleted' | 'invalid-body';

export type MessageActionResult =
  | { ok: true; conversationId: string }
  | { ok: false; reason: MessageActionReason; bodyError?: string };

/**
 * Mensagem + conversa, SEMPRE filtrada por tenant. Também garante que
 * a mensagem é OUTBOUND e não foi apagada (regra de negócio: o que o
 * cliente enviou é fato — só a resposta da IA é editável).
 */
async function getEditableMessage(
  tenantId: string,
  messageId: string,
): Promise<
  | { kind: 'ok'; message: { id: string; createdAt: Date }; conversationId: string }
  | { kind: 'not-found' | 'inbound' | 'deleted' }
> {
  const message = await prisma.message.findFirst({
    where: { id: messageId, conversation: { tenantId } },
    select: {
      id: true,
      direction: true,
      createdAt: true,
      deletedAt: true,
      conversationId: true,
    },
  });
  if (!message) return { kind: 'not-found' };
  if (message.direction === 'INBOUND') return { kind: 'inbound' };
  if (message.deletedAt !== null) return { kind: 'deleted' };
  return {
    kind: 'ok',
    message: { id: message.id, createdAt: message.createdAt },
    conversationId: message.conversationId,
  };
}

/**
 * Preview desnormalizado após edição/apagamento: se a mensagem tocada
 * é a MAIS RECENTE da conversa, o preview é recalculado (do novo corpo
 * na edição; da mensagem anterior no apagamento). Senão não mexe — a
 * lista do painel lê o campo desnormalizado sem join.
 */
async function syncPreviewIfLatest(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  conversationId: string,
  messageId: string,
  newBody: string | null,
): Promise<void> {
  const latest = await tx.message.findFirst({
    where: { conversationId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, body: true, deletedAt: true },
  });
  if (!latest || latest.id !== messageId) return;

  if (newBody !== null) {
    await tx.conversation.update({
      where: { id: conversationId },
      data: { lastMessagePreview: previewFromBody(newBody) },
    });
    return;
  }

  // Apagamento da mais recente: o preview volta para a mensagem
  // anterior não apagada (ou vazio se não houver).
  const previous = await tx.message.findFirst({
    where: { conversationId, deletedAt: null, id: { not: messageId } },
    orderBy: { createdAt: 'desc' },
    select: { body: true },
  });
  await tx.conversation.update({
    where: { id: conversationId },
    data: { lastMessagePreview: previous ? previewFromBody(previous.body) : '' },
  });
}

/** Edita o corpo (painel) — a mensagem no WhatsApp permanece original. */
export async function editMessageBody(
  tenantId: string,
  userId: string,
  messageId: string,
  body: string,
): Promise<MessageActionResult> {
  const parsed = editMessageBodySchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'invalid-body',
      bodyError: parsed.error.issues[0]?.message ?? 'Texto inválido.',
    };
  }

  const target = await getEditableMessage(tenantId, messageId);
  if (target.kind !== 'ok') return { ok: false, reason: target.kind };

  await prisma.$transaction(async (tx) => {
    await tx.message.update({
      where: { id: target.message.id },
      data: { body: parsed.data, editedAt: new Date() },
    });
    await syncPreviewIfLatest(tx, target.conversationId, target.message.id, parsed.data);
  });

  return { ok: true, conversationId: target.conversationId };
}

/** Apaga (soft) a mensagem no painel — o WhatsApp permanece como está. */
export async function deleteMessageSoft(
  tenantId: string,
  userId: string,
  messageId: string,
): Promise<MessageActionResult> {
  const target = await getEditableMessage(tenantId, messageId);
  if (target.kind !== 'ok') return { ok: false, reason: target.kind };

  await prisma.$transaction(async (tx) => {
    await tx.message.update({
      where: { id: target.message.id },
      data: { deletedAt: new Date(), deletedById: userId },
    });
    await syncPreviewIfLatest(tx, target.conversationId, target.message.id, null);
  });

  return { ok: true, conversationId: target.conversationId };
}
