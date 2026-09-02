'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@atendeia/database';
import { updateTenantNameSchema } from '@atendeia/validation';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';

/**
 * Server Actions do painel (Fase 4). Toda mutação revalida a sessão no
 * SERVIDOR e usa o tenant da sessão — o id nunca vem do formulário
 * (spec: nunca confiar no frontend para autorização).
 */

export type TenantSettingsState = {
  errors?: { name?: string[] };
  message?: string;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

/** Atualiza o nome da empresa (OWNER/ADMIN/MANAGER) com auditoria. */
export async function updateTenantNameAction(
  _prevState: TenantSettingsState,
  formData: FormData,
): Promise<TenantSettingsState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = updateTenantNameSchema.safeParse({ name: formData.get('name') });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  try {
    await prisma.tenant.update({
      where: { id: user.tenant.id },
      data: { name: parsed.data.name },
    });
    await prisma.auditLog.create({
      data: { action: 'tenant.update_name', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[painel] falha ao atualizar nome da empresa:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel');
  revalidatePath('/painel/configuracoes');
  return { message: 'Nome da empresa atualizado com sucesso.' };
}
