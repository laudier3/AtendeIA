'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';

import { getCurrentUser } from '@/lib/auth';
import { deleteMessageSoft, editMessageBody } from '@/lib/whatsapp/message-actions';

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
