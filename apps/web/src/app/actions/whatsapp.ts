'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { uuidSchema, whatsAppConnectionSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import { decryptSecret } from '@/lib/whatsapp/crypto';
import { FixedWindowRateLimitError, enforceFixedWindowRateLimit } from '@/lib/rate-limit-service';
import {
  WhatsAppLimitReachedError,
  deleteWhatsAppConnection,
  isUniqueViolation,
} from '@/lib/whatsapp/connection';
import { connectWhatsAppNumber, ConnectValidationError } from '@/lib/whatsapp/connect';
import { discoverWhatsAppNumbers, type DiscoveredWhatsAppNumber } from '@/lib/whatsapp/discovery';
import { getPhoneNumberInfo, WhatsAppGraphApiError } from '@/lib/whatsapp/graph';
import { metaAppCredentials } from '@/lib/whatsapp/meta-app';
import { NoActiveSubscriptionError } from '@/lib/subscription';

/**
 * Server Actions das conexões WhatsApp (Fases 4+7). O token viaja uma
 * única vez do formulário para cá (como uma senha), é ENCRIPTADO no banco
 * e nunca volta ao client; auditoria SEM secrets (§31). O gate de
 * assinatura e o limite de números são revalidados no backend — nunca
 * confiar no frontend (§12). Fase 7: conectar só com o token — a ação de
 * descoberta resolve WABA/número na API da Meta e o verify token é GERADO
 * no servidor (sem campo no formulário).
 */

export type WhatsAppConnectionState = {
  errors?: {
    phoneNumberId?: string[];
    businessAccountId?: string[];
    accessToken?: string[];
    displayName?: string[];
    displayPhone?: string[];
  };
  message?: string;
  /** Sucesso: token de verificação gerado + URL do webhook (exibir/copiar). */
  verifyToken?: string;
  webhookUrl?: string;
};

export type WhatsAppDiscoveryState = {
  /** Números encontrados para o token (modo automático). */
  numbers?: DiscoveredWhatsAppNumber[];
  message?: string;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar a conexão. Tente novamente em instantes.';

/** Limites da descoberta (consulta à Meta custa chamada de API): por usuário. */
const DISCOVERY_LIMIT = 20;
const DISCOVERY_WINDOW_SECONDS = 3600;

/**
 * "Buscar meu número": descobre WABA/número(s) do token na API da Meta.
 * Sessão + permissão + rate limit por usuário (a Meta tem cota de
 * requisições). Nada encontrado → mensagem honesta e o modo manual.
 */
export async function discoverWhatsAppNumbersAction(
  tokenInput: string,
): Promise<WhatsAppDiscoveryState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para configurar integrações.' };
  }

  const accessToken = tokenInput.trim();
  if (accessToken.length < 20 || accessToken.length > 1024) {
    return { message: 'Cole um token de acesso válido da Meta.' };
  }

  try {
    await enforceFixedWindowRateLimit(
      `whatsapp.discovery.${user.id}`,
      DISCOVERY_LIMIT,
      DISCOVERY_WINDOW_SECONDS,
    );
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) return { message: error.message };
    throw error;
  }

  try {
    const credentials = metaAppCredentials();
    const numbers = await discoverWhatsAppNumbers(
      accessToken,
      credentials ? `${credentials.appId}|${credentials.appSecret}` : null,
    );
    if (!numbers) {
      return {
        message:
          'Não encontrei números para este token automaticamente. Use a configuração manual abaixo.',
      };
    }
    return { numbers };
  } catch (error) {
    // Erros das libs do Graph já são sanitizados (sem token/logs PII).
    console.error('[whatsapp] falha na descoberta de números:', error);
    return {
      message: 'Não foi possível buscar os números agora. Use a configuração manual abaixo.',
    };
  }
}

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
    autoSubscribe: formData.get('autoSubscribe') ?? undefined,
    displayName: formData.get('displayName') ?? undefined,
    displayPhone: formData.get('displayPhone') ?? undefined,
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  // Valida o token contra o número ANTES de salvar: falha rápida e
  // amigável em vez de conexão quebrada; sucesso completa o card com o
  // nome/telefone reais da Meta (até no modo manual).
  let info: { displayName: string | null; displayPhoneNumber: string | null } | null = null;
  try {
    info = await getPhoneNumberInfo(parsed.data.accessToken, parsed.data.phoneNumberId);
  } catch (error) {
    if (error instanceof WhatsAppGraphApiError && (error.status === 401 || error.status === 400)) {
      return {
        errors: { accessToken: ['Token inválido, expirado ou sem acesso a este número.'] },
      };
    }
    if (error instanceof WhatsAppGraphApiError && error.status === 404) {
      return {
        errors: { phoneNumberId: ['Número não encontrado para este token na Meta.'] },
      };
    }
    // Rede/timeout/5xx: não bloqueia o save — a Meta pode estar instável.
    console.warn('[whatsapp] falha ao validar o número na Meta:', error);
  }

  try {
    const { verifyToken, webhookUrl, autoMessage } = await connectWhatsAppNumber({
      tenantId: user.tenant.id,
      phoneNumberId: parsed.data.phoneNumberId,
      businessAccountId: parsed.data.businessAccountId,
      accessToken: parsed.data.accessToken,
      ...(parsed.data.displayName ? { displayName: parsed.data.displayName } : {}),
      ...(parsed.data.displayPhone ? { phone: parsed.data.displayPhone } : {}),
      // Modo manual (sem dados do picker): usa o que a Meta informou.
      ...(!parsed.data.displayName && info?.displayName ? { displayName: info.displayName } : {}),
      ...(!parsed.data.displayPhone && info?.displayPhoneNumber
        ? { phone: info.displayPhoneNumber }
        : {}),
      autoSubscribe: parsed.data.autoSubscribe === 'on',
    });

    await prisma.auditLog.create({
      data: { action: 'whatsapp.connection_created', userId: user.id, tenantId: user.tenant.id },
    });
    revalidatePath('/painel/integracoes');

    return {
      message: autoMessage ?? 'Conexão criada. Configure o webhook da Meta para ativá-la.',
      verifyToken,
      webhookUrl,
    };
  } catch (error) {
    if (error instanceof NoActiveSubscriptionError) {
      return { message: 'Assine um plano para conectar o WhatsApp ao seu painel.' };
    }
    if (error instanceof WhatsAppLimitReachedError) return { message: error.message };
    if (error instanceof ConnectValidationError) {
      return { errors: { businessAccountId: [error.message] } };
    }
    if (isUniqueViolation(error)) {
      return { message: 'Este número já está conectado neste painel.' };
    }
    console.error('[whatsapp] falha ao criar conexão:', error);
    return { message: GENERIC_SAVE_ERROR };
  }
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

export type RevealSecretState = {
  token?: string;
  message?: string;
};

/**
 * Revela o token de verificação de UMA conexão — só Dono/Admin, só sob
 * demanda e SEMPRE auditado (quem revelou, quando e qual conexão). O
 * token NUNCA é renderizado na página (nem no HTML inicial): ele volta
 * apenas como resposta desta ação, após a auditoria.
 */
export async function revealVerifyTokenAction(
  _prevState: RevealSecretState,
  formData: FormData,
): Promise<RevealSecretState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (user.tenant.role !== 'OWNER' && user.tenant.role !== 'ADMIN') {
    return { message: 'Somente o dono ou um administrador pode revelar esta credencial.' };
  }
  const connectionId = String(formData.get('connectionId') ?? '');
  if (!uuidSchema.safeParse(connectionId).success) {
    return { message: 'Conexão inválida. Recarregue a página.' };
  }
  const connection = await prisma.whatsAppConnection.findFirst({
    where: { id: connectionId, tenantId: user.tenant.id },
    select: { verifyTokenEncrypted: true },
  });
  if (!connection?.verifyTokenEncrypted) {
    return { message: 'Este número não tem token de verificação salvo.' };
  }
  const token = decryptSecret(connection.verifyTokenEncrypted, process.env.AUTH_SECRET ?? '');
  if (token === null) {
    return { message: 'Não foi possível recuperar a credencial. Tente novamente.' };
  }
  await prisma.auditLog.create({
    data: {
      action: 'integration.secret_revealed',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { connectionId, kind: 'verify_token' },
    },
  });
  return { token };
}
