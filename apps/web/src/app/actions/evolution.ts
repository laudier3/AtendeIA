'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import {
  EvolutionNotConfiguredError,
  connectEvolutionInstance,
  deleteEvolutionInstance,
  disconnectEvolutionInstance,
  getEvolutionQr,
} from '@/lib/evolution/evolution-instance';
import { EvolutionApiError } from '@/lib/evolution/evolution-client';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';
import { NoActiveSubscriptionError } from '@/lib/subscription';
import { WhatsAppLimitReachedError } from '@/lib/whatsapp/connection';

/**
 * Server Actions da integração Evolution (WhatsApp via QR). Nenhum secret
 * cruza esta fronteira: a instância é criada/recuperada no backend com a
 * apikey global do servidor e o client só recebe estado + QR (credencial
 * de pareamento, de propósito — o dono da conta escaneia). Gate de
 * assinatura e limite do plano são revalidados no backend — nunca
 * confiar no frontend (§12). Reconexão SEMPRE disparada pelo usuário.
 */

export type EvolutionActionState = { message?: string };

const GENERIC_ERROR = 'Não foi possível concluir agora. Tente novamente em instantes.';

/** Sessão + permissão + rate limit por tenant (as ações custam chamada à Evolution). */
async function authorizeEvolutionAction(): Promise<
  { ok: true; tenantId: string; userId: string } | { ok: false; message: string }
> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { ok: false, message: 'Seu perfil não tem permissão para configurar integrações.' };
  }
  try {
    await enforceFixedWindowRateLimit(`ratelimit:evolution-actions:${user.tenant.id}`, 10, 60);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) return { ok: false, message: error.message };
    throw error;
  }
  return { ok: true, tenantId: user.tenant.id, userId: user.id };
}

/** Mensagem amigável por erro conhecido (sem internals/secrets). */
function friendlyEvolutionError(error: unknown): string {
  if (error instanceof NoActiveSubscriptionError) {
    return 'Assine um plano para conectar o WhatsApp ao seu painel.';
  }
  if (error instanceof WhatsAppLimitReachedError) return error.message;
  if (error instanceof EvolutionNotConfiguredError) {
    return 'A Evolution API não está configurada neste servidor. Fale com o administrador.';
  }
  if (error instanceof EvolutionApiError) return error.message;
  return GENERIC_ERROR;
}

/**
 * Conecta/recupera a instância e gera o QR (1ª vez ou reconexão).
 * Sucesso devolve a mensagem de próximo passo; o card lê o estado pelo
 * polling (nenhum secret volta nesta ação).
 */
export async function connectEvolutionAction(
  _prevState: EvolutionActionState,
  _formData: FormData,
): Promise<EvolutionActionState> {
  const auth = await authorizeEvolutionAction();
  if (!auth.ok) return { message: auth.message };

  try {
    await connectEvolutionInstance(auth.tenantId);
    await prisma.auditLog.create({
      data: {
        action: 'evolution.instance_connected',
        userId: auth.userId,
        tenantId: auth.tenantId,
      },
    });
    revalidatePath('/painel/integracoes');
    return { message: 'QR Code gerado. Escaneie com o WhatsApp do número que quer conectar.' };
  } catch (error) {
    console.error('[evolution] falha ao conectar instância:', error);
    return { message: friendlyEvolutionError(error) };
  }
}

/** Força um QR novo (botão "Gerar novo QR") — o QR expira em ~1 minuto. */
export async function refreshEvolutionQrAction(): Promise<EvolutionActionState> {
  const auth = await authorizeEvolutionAction();
  if (!auth.ok) return { message: auth.message };

  try {
    const { instance, qr } = await getEvolutionQr(auth.tenantId, { force: true });
    if (!instance) return { message: 'Nenhuma instância para reconectar. Clique em Conectar.' };
    if (!qr) return { message: 'Não foi possível obter um QR Code agora. Tente novamente.' };
    revalidatePath('/painel/integracoes');
    return { message: 'QR Code atualizado.' };
  } catch (error) {
    console.error('[evolution] falha ao atualizar QR:', error);
    return { message: friendlyEvolutionError(error) };
  }
}

/** Desconecta o número (logout do WhatsApp Web) — mantém a instância. */
export async function disconnectEvolutionAction(
  _prevState: EvolutionActionState,
  _formData: FormData,
): Promise<EvolutionActionState> {
  const auth = await authorizeEvolutionAction();
  if (!auth.ok) return { message: auth.message };

  try {
    const disconnected = await disconnectEvolutionInstance(auth.tenantId);
    if (!disconnected) return { message: 'Nenhuma instância para desconectar.' };
    await prisma.auditLog.create({
      data: {
        action: 'evolution.instance_disconnected',
        userId: auth.userId,
        tenantId: auth.tenantId,
      },
    });
    revalidatePath('/painel/integracoes');
    return { message: 'Número desconectado.' };
  } catch (error) {
    console.error('[evolution] falha ao desconectar instância:', error);
    return { message: friendlyEvolutionError(error) };
  }
}

/** Remove a integração (apaga a instância no banco e na Evolution). */
export async function deleteEvolutionAction(
  _prevState: EvolutionActionState,
  _formData: FormData,
): Promise<EvolutionActionState> {
  const auth = await authorizeEvolutionAction();
  if (!auth.ok) return { message: auth.message };

  try {
    const deleted = await deleteEvolutionInstance(auth.tenantId);
    if (deleted === 0) return { message: 'Nenhuma instância para remover.' };
    await prisma.auditLog.create({
      data: { action: 'evolution.instance_deleted', userId: auth.userId, tenantId: auth.tenantId },
    });
    revalidatePath('/painel/integracoes');
    return { message: 'Integração removida.' };
  } catch (error) {
    console.error('[evolution] falha ao remover instância:', error);
    return { message: GENERIC_ERROR };
  }
}
