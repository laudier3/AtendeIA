'use server';

import { revalidatePath, updateTag } from 'next/cache';
import { prisma } from '@smartatende/database';
import {
  supportFaqCreateSchema,
  supportFaqUpdateSchema,
  uuidSchema,
} from '@smartatende/validation';

import { requireSuperAdmin } from '@/lib/admin/authz';
import {
  createSupportFaqItem,
  deleteSupportFaqItem,
  setSupportFaqItemActive,
  updateSupportFaqItem,
} from '@/lib/support-faq';

/**
 * Server Actions do editor da FAQ de suporte do SaaS (/admin/faq).
 * Permissão revalidada no SERVIDOR em CADA action (requireSuperAdmin) —
 * o client nunca informa escopo. O chat de suporte do painel consome a
 * mesma tabela (SupportFaqItem): updateTag invalida a tag de leitura no
 * próximo request (read-your-own-writes — o padrão desta versão do Next
 * para server actions) e o painel (force-dynamic) relê a cada request.
 */

export type SupportFaqAdminState = {
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

async function auditSupportFaq(
  action: string,
  adminUserId: string,
  metadata: Record<string, string | number | boolean | null>,
): Promise<void> {
  try {
    await prisma.auditLog.create({ data: { action, userId: adminUserId, metadata } });
  } catch (error) {
    console.warn('[admin] falha ao auditar FAQ de suporte:', error);
  }
}

export async function createSupportFaqAction(
  _prevState: SupportFaqAdminState,
  formData: FormData,
): Promise<SupportFaqAdminState> {
  const admin = await requireSuperAdmin();

  const parsed = supportFaqCreateSchema.safeParse({
    question: formData.get('question'),
    answer: formData.get('answer'),
  });
  if (!parsed.success) {
    return { message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
  }

  try {
    const item = await createSupportFaqItem(parsed.data);
    await auditSupportFaq('admin.support_faq_created', admin.id, { supportFaqId: item.id });
  } catch (error) {
    console.error('[admin] falha ao criar FAQ de suporte:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  updateTag('support-faq');
  revalidatePath('/admin/faq');
  return { ok: true, message: 'FAQ adicionada. O chat de suporte já a usa.' };
}

export async function updateSupportFaqAction(
  _prevState: SupportFaqAdminState,
  formData: FormData,
): Promise<SupportFaqAdminState> {
  const admin = await requireSuperAdmin();

  const parsed = supportFaqUpdateSchema.safeParse({
    id: formData.get('id'),
    question: formData.get('question'),
    answer: formData.get('answer'),
  });
  if (!parsed.success) {
    return { message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
  }

  try {
    const updated = await updateSupportFaqItem(parsed.data);
    if (!updated) return { message: 'Item não encontrado.' };
    await auditSupportFaq('admin.support_faq_updated', admin.id, { supportFaqId: updated.id });
  } catch (error) {
    console.error('[admin] falha ao editar FAQ de suporte:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  updateTag('support-faq');
  revalidatePath('/admin/faq');
  return { ok: true, message: 'FAQ atualizada.' };
}

export async function toggleSupportFaqActiveAction(
  _prevState: SupportFaqAdminState,
  formData: FormData,
): Promise<SupportFaqAdminState> {
  const admin = await requireSuperAdmin();

  const id = uuidSchema.safeParse(formData.get('id'));
  if (!id.success) return { message: 'Item inválido.' };
  const active = String(formData.get('active') ?? '') === 'true';

  try {
    const updated = await setSupportFaqItemActive(id.data, active);
    if (!updated) return { message: 'Item não encontrado.' };
    await auditSupportFaq('admin.support_faq_active_changed', admin.id, {
      supportFaqId: updated.id,
      active,
    });
  } catch (error) {
    console.error('[admin] falha ao alterar FAQ de suporte:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  updateTag('support-faq');
  revalidatePath('/admin/faq');
  return {
    ok: true,
    message: active
      ? 'FAQ reativada — voltou ao chat de suporte.'
      : 'FAQ desativada — saiu do chat de suporte.',
  };
}

export async function deleteSupportFaqAction(
  _prevState: SupportFaqAdminState,
  formData: FormData,
): Promise<SupportFaqAdminState> {
  const admin = await requireSuperAdmin();

  const id = uuidSchema.safeParse(formData.get('id'));
  if (!id.success) return { message: 'Item inválido.' };

  try {
    const deleted = await deleteSupportFaqItem(id.data);
    if (!deleted) return { message: 'Item não encontrado.' };
    await auditSupportFaq('admin.support_faq_deleted', admin.id, { supportFaqId: id.data });
  } catch (error) {
    console.error('[admin] falha ao excluir FAQ de suporte:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  updateTag('support-faq');
  revalidatePath('/admin/faq');
  return { ok: true, message: 'FAQ excluída.' };
}
