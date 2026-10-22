'use server';

import { revalidatePath } from 'next/cache';
import { feedbackAdminUpdateSchema } from '@smartatende/validation';

import { requireSuperAdmin } from '@/lib/admin/authz';
import { adminUpdateFeedback } from '@/lib/feedback/feedback-core';

/**
 * Triagem administrativa do feedback (detalhe em /admin/feedback/[id]):
 * status e/ou prioridade. Permissão revalidada no SERVIDOR em cada action
 * (requireSuperAdmin) e transição auditada no AuditLog pela camada de
 * dados — o histórico fica no próprio mecanismo de auditoria do projeto.
 */

export type FeedbackAdminState = {
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

export async function updateFeedbackTriageAction(
  _prevState: FeedbackAdminState,
  formData: FormData,
): Promise<FeedbackAdminState> {
  const admin = await requireSuperAdmin();

  const parsed = feedbackAdminUpdateSchema.safeParse({
    id: formData.get('id'),
    status: formData.get('status') || undefined,
    priority: formData.get('priority') || undefined,
  });
  if (!parsed.success) {
    return { message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
  }

  try {
    const result = await adminUpdateFeedback({
      feedbackId: parsed.data.id,
      status: parsed.data.status,
      priority: parsed.data.priority,
      adminUserId: admin.id,
    });
    if (result === 'not_found') return { message: 'Feedback não encontrado.' };
  } catch (error) {
    console.error('[admin] falha ao atualizar feedback:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  revalidatePath(`/admin/feedback/${parsed.data.id}`);
  revalidatePath('/admin/feedback');
  return { ok: true, message: 'Triagem salva.' };
}
