'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';

import { getCurrentUser } from '@/lib/auth';
import { deleteMessageSoft, editMessageBody } from '@/lib/whatsapp/message-actions';
import { resumeConversationFromHumanActive } from '@/lib/whatsapp/handoff-core';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';

/**
 * Server Actions de edição/apagamento de mensagens (painel). O tenant
 * e o usuário vêm SEMPRE da sessão — o messageId do formulário só é
 * usado dentro de uma busca escopada por tenant (anti-IDOR estrutural,
 * spec §19). Editar/apagar vale apenas para a representação interna:
 * a mensagem enviada no WhatsApp permanece como está (§13, honesto).
 */

export type MessageActionState = { message?: string; ok?: boolean };

// Textos FIXOS por motivo — nunca detalhe interno para o client.
const REASON_TEXTS: Record<string, string> = {
  'not-found': 'Mensagem não encontrada.',
  inbound: 'Apenas mensagens enviadas pela IA podem ser alteradas.',
  deleted: 'Esta mensagem já foi apagada.',
};

export async function editMessageAction(
  _prevState: MessageActionState,
  formData: FormData,
): Promise<MessageActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const messageId = String(formData.get('messageId') ?? '');
  const body = String(formData.get('body') ?? '');

  let result;
  try {
    result = await editMessageBody(user.tenant.id, user.id, messageId, body);
  } catch (error) {
    console.error('[mensagens] falha ao editar:', error);
    return { message: 'Não foi possível salvar. Tente novamente em instantes.' };
  }

  if (!result.ok) {
    if (result.reason === 'invalid-body') {
      return { message: result.bodyError ?? REASON_TEXTS[result.reason] ?? 'Texto inválido.' };
    }
    return { message: REASON_TEXTS[result.reason] ?? 'Não foi possível salvar.' };
  }

  await prisma.auditLog.create({
    data: { action: 'message.edit', userId: user.id, tenantId: user.tenant.id },
  });

  revalidatePath(`/painel/conversas/${result.conversationId}`);
  revalidatePath('/painel/conversas');
  return { message: 'Mensagem editada (somente no painel).', ok: true };
}

export async function deleteMessageAction(
  _prevState: MessageActionState,
  formData: FormData,
): Promise<MessageActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const messageId = String(formData.get('messageId') ?? '');

  let result;
  try {
    result = await deleteMessageSoft(user.tenant.id, user.id, messageId);
  } catch (error) {
    console.error('[mensagens] falha ao apagar:', error);
    return { message: 'Não foi possível apagar. Tente novamente em instantes.' };
  }

  if (!result.ok) {
    return { message: REASON_TEXTS[result.reason] ?? 'Não foi possível apagar.' };
  }

  await prisma.auditLog.create({
    data: { action: 'message.delete', userId: user.id, tenantId: user.tenant.id },
  });

  revalidatePath(`/painel/conversas/${result.conversationId}`);
  revalidatePath('/painel/conversas');
  return { message: 'Mensagem apagada (somente no painel).', ok: true };
}

export type ConversationDeleteState = { message?: string; ok?: boolean };

/**
 * Apaga uma conversa do painel (soft delete, espelho de Message.deletedAt).
 * Escopo SEMPRE da sessão (anti-IDOR): updateMany condicional por tenant
 * e deletedAt: null — corrida entre dois cliques apaga uma vez só.
 * Com `redirectToList === 'list'` (botão do cabeçalho da conversa) a
 * action redireciona para a lista; na linha da lista o RSC revalidado
 * faz a linha sumir sozinho.
 */
export async function deleteConversationAction(
  _prevState: ConversationDeleteState,
  formData: FormData,
): Promise<ConversationDeleteState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const conversationId = String(formData.get('conversationId') ?? '');
  const redirectToList = String(formData.get('redirectToList') ?? '') === 'list';

  let deleted: number;
  try {
    const result = await prisma.conversation.updateMany({
      where: { id: conversationId, tenantId: user.tenant.id, deletedAt: null },
      data: { deletedAt: new Date(), deletedById: user.id },
    });
    deleted = result.count;
  } catch (error) {
    console.error('[mensagens] falha ao apagar conversa:', error);
    return { message: 'Não foi possível apagar. Tente novamente em instantes.' };
  }

  if (deleted === 0) {
    return { message: 'Conversa não encontrada.' };
  }

  await prisma.auditLog.create({
    data: { action: 'conversation.delete', userId: user.id, tenantId: user.tenant.id },
  });

  // Tempo real do sino: a conversa excluída pode estar na lista de não
  // lidas — o header do painel refaz o feed na hora.
  await publishConversationEvent({ tenantId: user.tenant.id, type: 'notification' });

  revalidatePath('/painel');
  revalidatePath('/painel/conversas');
  revalidatePath(`/painel/conversas/${conversationId}`);

  if (redirectToList) redirect('/painel/conversas');

  return { message: 'Conversa apagada do painel.', ok: true };
}

export type ResumeHumanActiveState = { message?: string; ok?: boolean };

/**
 * "Devolver para a IA" (painel): transição HUMAN_ACTIVE → OPEN sem
 * esperar a janela dos 60 minutos (spec §16 — a exceção controlada pelo
 * HUMANO do painel). Escopo sempre da sessão; o updateMany condicional
 * em handoff-core é idempotente e audita reason:'panel'. Se a conversa
 * já não está HUMAN_ACTIVE (outra aba reativou), a ação responde ok
 * mesmo assim — o estado desejado (IA respondendo) já é o atual.
 */
export async function resumeHumanActiveAction(
  _prevState: ResumeHumanActiveState,
  formData: FormData,
): Promise<ResumeHumanActiveState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const conversationId = String(formData.get('conversationId') ?? '');

  let resumed: boolean;
  try {
    resumed = await resumeConversationFromHumanActive(user.tenant.id, conversationId, 'panel');
  } catch (error) {
    console.error('[mensagens] falha ao devolver conversa para a IA:', error);
    return { message: 'Não foi possível liberar agora. Tente novamente em instantes.' };
  }

  await publishConversationEvent({ tenantId: user.tenant.id, conversationId, type: 'message' });

  revalidatePath('/painel');
  revalidatePath('/painel/conversas');
  revalidatePath(`/painel/conversas/${conversationId}`);

  return resumed
    ? { message: 'A IA voltou a responder nesta conversa.', ok: true }
    : { message: 'A conversa não está mais em atendimento humano.', ok: true };
}
