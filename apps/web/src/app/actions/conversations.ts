'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { uuidSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { markConversationRead } from '@/lib/whatsapp/conversation-core';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';

/**
 * Server Actions da conversa (Fase 4+). Marcar como lida é chamada de
 * EFEITO no client (ao abrir a conversa) — não de formulário, por isso
 * o argumento direto em vez de FormData.
 */

/**
 * Marca a conversa como lida ao abrir (UNREAD → OPEN). Falha silenciosa
 * de propósito: abrir a conversa não pode mostrar erro por causa do sino.
 * Auditoria em try/catch (não derruba o fluxo do painel).
 */
export async function markConversationReadAction(conversationId: string): Promise<{ ok: boolean }> {
  const user = await getCurrentUser();
  if (!user || !uuidSchema.safeParse(conversationId).success) return { ok: false };

  const ok = await markConversationRead(user.tenant.id, conversationId);
  if (ok) {
    // Tempo real do sino: abrir a conversa reduz as não lidas — o
    // header do painel refaz o feed na hora (sem esperar os 15s).
    await publishConversationEvent({ tenantId: user.tenant.id, type: 'notification' });
    try {
      await prisma.auditLog.create({
        data: { action: 'conversation.mark_read', userId: user.id, tenantId: user.tenant.id },
      });
    } catch (error) {
      console.error('[painel] falha ao auditar mark_read:', error);
    }
    revalidatePath(`/painel/conversas/${conversationId}`);
    revalidatePath('/painel/conversas');
    revalidatePath('/painel');
    // O sino e o badge da sidebar vivem no LAYOUT do painel — sem esse
    // revalidate o número só some no próximo polling (15s) ou navegação.
    revalidatePath('/painel', 'layout');
  }
  return { ok };
}
