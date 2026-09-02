'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@atendeia/database';
import { uuidSchema, whatsAppConnectionSchema } from '@atendeia/validation';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import {
  WhatsAppLimitReachedError,
  createWhatsAppConnection,
  deleteWhatsAppConnection,
} from '@/lib/whatsapp/connection';
import { NoActiveSubscriptionError } from '@/lib/subscription';

/**
 * Server Actions das conexões WhatsApp (Fase 4). O token viaja uma única
 * vez do formulário para cá (como uma senha), é ENCRIPTADO no banco e
 * nunca volta ao client; auditoria SEM secrets (§31). O gate de
 * assinatura e o limite de números são revalidados no backend — nunca
 * confiar no frontend (§12).
 */

export type WhatsAppConnectionState = {
  errors?: {
    phoneNumberId?: string[];
    businessAccountId?: string[];
    accessToken?: string[];
    verifyToken?: string[];
  };
  message?: string;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar a conexão. Tente novamente em instantes.';

export async function createWhatsAppConnectionAction(
  _prevState: WhatsAppConnectionState,
  formData: FormData,
): Promise<WhatsAppConnectionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para configurar integrações.' };
  }

  const parsed = whatsAppConnectionSchema.safeParse({
    phoneNumberId: formData.get('phoneNumberId'),
    businessAccountId: formData.get('businessAccountId'),
    accessToken: formData.get('accessToken'),
    verifyToken: formData.get('verifyToken'),
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  try {
    await createWhatsAppConnection({ tenantId: user.tenant.id, ...parsed.data });
  } catch (error) {
    if (error instanceof NoActiveSubscriptionError) {
      return { message: 'Assine um plano para conectar o WhatsApp ao seu painel.' };
    }
    if (error instanceof WhatsAppLimitReachedError) return { message: error.message };
    console.error('[whatsapp] falha ao criar conexão:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  await prisma.auditLog.create({
    data: { action: 'whatsapp.connection_created', userId: user.id, tenantId: user.tenant.id },
  });
  revalidatePath('/painel/integracoes');
  return { message: 'Conexão criada. Siga a verificação do webhook abaixo para ativá-la.' };
}

export async function deleteWhatsAppConnectionAction(
  _prevState: WhatsAppConnectionState,
  formData: FormData,
): Promise<WhatsAppConnectionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para configurar integrações.' };
  }

  const rawId = formData.get('connectionId');
  const parsed = uuidSchema.safeParse(rawId);
  if (!parsed.success) return { message: 'Conexão inválida.' };

  // deleteMany escopado por tenant: ID de outro tenant não exclui nada.
  const deleted = await deleteWhatsAppConnection(user.tenant.id, parsed.data);
  if (deleted === 0) return { message: 'Conexão não encontrada.' };

  await prisma.auditLog.create({
    data: { action: 'whatsapp.connection_deleted', userId: user.id, tenantId: user.tenant.id },
  });
  revalidatePath('/painel/integracoes');
  return { message: 'Conexão removida.' };
}
