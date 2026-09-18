'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { onlyDigits, updateProfileSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import {
  AVATAR_MAX_BYTES,
  deleteAvatarFile,
  detectImageType,
  saveAvatar,
} from '@/lib/avatar-storage';
import { updateProfile } from '@/lib/profile-core';

/**
 * Server Actions do perfil (Configurações → Meu perfil). O usuário
 * editado é SEMPRE o da sessão validada — o id nunca vem do formulário
 * (anti-IDOR estrutural, spec §9/§19). O arquivo do avatar é validado
 * no BACKEND (magic bytes + 2MB — o client é só conveniência) e o
 * arquivo antigo é removido ao substituir/remover.
 */

export type ProfileState = {
  errors?: {
    name?: string[];
    phone?: string[];
    documentType?: string[];
    document?: string[];
    zipCode?: string[];
    address?: string[];
    addressNumber?: string[];
    complement?: string[];
    neighborhood?: string[];
    city?: string[];
    state?: string[];
    country?: string[];
  };
  message?: string;
};

export type AvatarState = { message?: string; ok?: boolean };

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

/** Máscaras digitadas no client são removidas AQUI (nunca confiar nelas). */
function digitsOf(formData: FormData, key: string): string {
  return onlyDigits(String(formData.get(key) ?? ''));
}

export async function updateProfileAction(
  _prevState: ProfileState,
  formData: FormData,
): Promise<ProfileState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const parsed = updateProfileSchema.safeParse({
    name: formData.get('name'),
    phone: digitsOf(formData, 'phone'),
    documentType: formData.get('documentType'),
    document: digitsOf(formData, 'document'),
    zipCode: digitsOf(formData, 'zipCode'),
    address: formData.get('address'),
    addressNumber: formData.get('addressNumber'),
    complement: formData.get('complement'),
    neighborhood: formData.get('neighborhood'),
    city: formData.get('city'),
    state: formData.get('state'),
    country: formData.get('country'),
  });

  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  try {
    await updateProfile(user.id, parsed.data);
    await prisma.auditLog.create({
      data: { action: 'user.update_profile', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[perfil] falha ao atualizar perfil:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/configuracoes');
  revalidatePath('/painel', 'layout'); // header mostra o nome do usuário
  return { message: 'Perfil atualizado com sucesso.' };
}

export async function uploadAvatarAction(
  _prevState: AvatarState,
  formData: FormData,
): Promise<AvatarState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const file = formData.get('avatar');
  if (!(file instanceof File) || file.size === 0) {
    return { message: 'Escolha uma imagem para enviar.' };
  }
  // Validação DEFINITIVA no backend — tamanho e conteúdo (magic bytes),
  // nunca a extensão declarada pelo client.
  if (file.size > AVATAR_MAX_BYTES) {
    return { message: 'A imagem deve ter no máximo 2 MB.' };
  }

  let buffer: Uint8Array;
  try {
    buffer = new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    console.error('[perfil] falha ao ler o arquivo do avatar:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  const type = detectImageType(buffer);
  if (type === null) {
    return { message: 'Formato inválido. Envie uma imagem JPG, PNG ou WebP.' };
  }

  let saved: { fileName: string; url: string };
  try {
    saved = await saveAvatar(buffer, type);
  } catch (error) {
    console.error('[perfil] falha ao gravar o avatar:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  // Substituição: grava o novo, atualiza o banco e SÓ então remove o
  // arquivo antigo (ordem anti-perda: se o update falhar, o antigo
  // continua válido e o novo vira órfão inofensivo).
  const previous = await prisma.user.findUnique({
    where: { id: user.id },
    select: { avatarUrl: true },
  });
  try {
    await prisma.user.update({ where: { id: user.id }, data: { avatarUrl: saved.url } });
  } catch (error) {
    console.error('[perfil] falha ao atualizar o avatar no banco:', error);
    await deleteAvatarFile(saved.fileName);
    return { message: GENERIC_SAVE_ERROR };
  }

  if (previous?.avatarUrl) {
    await deleteAvatarFile(previous.avatarUrl.split('/').pop() ?? '');
  }
  await prisma.auditLog.create({
    data: { action: 'user.upload_avatar', userId: user.id, tenantId: user.tenant.id },
  });

  revalidatePath('/painel/configuracoes');
  return { message: 'Foto atualizada com sucesso.', ok: true };
}

export async function removeAvatarAction(): Promise<AvatarState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const previous = await prisma.user.findUnique({
    where: { id: user.id },
    select: { avatarUrl: true },
  });
  if (!previous?.avatarUrl) {
    return { message: 'Nenhuma foto para remover.' };
  }

  try {
    await prisma.user.update({ where: { id: user.id }, data: { avatarUrl: null } });
  } catch (error) {
    console.error('[perfil] falha ao remover o avatar do banco:', error);
    return { message: GENERIC_SAVE_ERROR };
  }
  await deleteAvatarFile(previous.avatarUrl.split('/').pop() ?? '');
  await prisma.auditLog.create({
    data: { action: 'user.remove_avatar', userId: user.id, tenantId: user.tenant.id },
  });

  revalidatePath('/painel/configuracoes');
  return { message: 'Foto removida.', ok: true };
}
