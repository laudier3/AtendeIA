'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';

import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { WhatsAppLimitReachedError, isUniqueViolation } from '@/lib/whatsapp/connection';
import { connectWhatsAppNumber } from '@/lib/whatsapp/connect';
import { decryptOAuthPayload, resolveOAuthNumber } from '@/lib/whatsapp/oauth';
import { clearOAuthCookie, getOAuthCookie } from '@/lib/whatsapp/oauth-cookie';
import { NoActiveSubscriptionError } from '@/lib/subscription';

/**
 * Server Action do picker do OAuth (Fase 9): o cliente escolhe o número
 * após autorizar no Facebook. O formulário envia SÓ o phoneNumberId —
 * token, WABA e display vêm do payload ENCRIPTADO do cookie (fonte de
 * verdade do servidor; nunca confiar em valores enviados pelo client).
 */

export type OAuthConnectState = {
  message?: string;
};

const META_ID_PATTERN = /^\d{8,64}$/;

export async function connectOAuthNumberAction(
  _prevState: OAuthConnectState,
  formData: FormData,
): Promise<OAuthConnectState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para configurar integrações.' };
  }

  const rawPhoneNumberId = formData.get('phoneNumberId');
  const phoneNumberId = typeof rawPhoneNumberId === 'string' ? rawPhoneNumberId.trim() : '';
  if (!META_ID_PATTERN.test(phoneNumberId)) {
    return { message: 'Número inválido.' };
  }

  const encoded = await getOAuthCookie();
  const payload = encoded ? decryptOAuthPayload(encoded, process.env.AUTH_SECRET ?? '') : null;
  // Sem payload válido (expirado/adulterado) → o fluxo recomeça.
  if (!payload) redirect('/painel/integracoes?oauth=expirado');

  const chosen = resolveOAuthNumber(payload, phoneNumberId);
  if (!chosen) {
    return {
      message: 'Número não encontrado na autorização. Refazer o login com o Facebook.',
    };
  }

  try {
    await connectWhatsAppNumber({
      tenantId: user.tenant.id,
      phoneNumberId: chosen.phoneNumberId,
      businessAccountId: chosen.businessAccountId,
      accessToken: payload.accessToken,
      ...(chosen.displayName ? { displayName: chosen.displayName } : {}),
      ...(chosen.displayPhoneNumber ? { phone: chosen.displayPhoneNumber } : {}),
      autoSubscribe: true,
    });
  } catch (error) {
    if (error instanceof NoActiveSubscriptionError) {
      return { message: 'Assine um plano para conectar o WhatsApp ao seu painel.' };
    }
    if (error instanceof WhatsAppLimitReachedError) return { message: error.message };
    if (isUniqueViolation(error)) {
      return { message: 'Este número já está conectado neste painel.' };
    }
    console.error('[whatsapp] falha ao conectar via OAuth:', error);
    return { message: 'Não foi possível salvar a conexão. Tente novamente em instantes.' };
  }

  await prisma.auditLog.create({
    data: {
      action: 'whatsapp.oauth.connection_created',
      userId: user.id,
      tenantId: user.tenant.id,
    },
  });
  await clearOAuthCookie();
  revalidatePath('/painel/integracoes');

  // redirect() sempre FORA de try/catch (contrato do Next 16).
  redirect('/painel/integracoes?oauth=ok');
}
