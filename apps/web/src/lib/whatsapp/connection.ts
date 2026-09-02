import 'server-only';

import { prisma } from '@atendeia/database';

import { encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { ACTIVE_SUBSCRIPTION_STATUSES, NoActiveSubscriptionError } from '@/lib/subscription';

/**
 * Conexões com a WhatsApp Cloud API (Fase 4). Regras de segurança:
 * - TODA leitura/escrita escopada pelo tenantId da sessão validada
 *   (nunca confiar no frontend — spec §12).
 * - O access token é gravado apenas ENCRIPTADO (AES-256-GCM, chave
 *   derivada de AUTH_SECRET) e nunca devolvido ao client; o verify
 *   token só existe como SHA-256.
 * - Criar conexão revalida a assinatura e o limite `whatsappNumbers`
 *   do plano ASSINADO dentro de uma transação — a autorização real é
 *   sempre aqui, no backend.
 */

/** Limite de números do plano atingido. */
export class WhatsAppLimitReachedError extends Error {
  constructor(limit: number) {
    super(`Limite de ${limit} número(s) de WhatsApp do seu plano atingido`);
    this.name = 'WhatsAppLimitReachedError';
  }
}

/** AUTH_SECRET ausente → falha-fechada (não há como encriptar com segurança). */
function requireAuthSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) {
    throw new Error(
      'AUTH_SECRET não está configurada no servidor — não é possível encriptar tokens do WhatsApp.',
    );
  }
  return secret;
}

export type WhatsAppConnectionView = {
  id: string;
  phoneNumberId: string;
  businessAccountId: string;
  status: 'PENDING_VERIFICATION' | 'ACTIVE';
  webhookVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

// Seleção SEM secrets: o token encriptado e o hash do verify token nunca
// saem desta camada (spec §31: nunca expor segredos).
const VIEW_SELECT = {
  id: true,
  phoneNumberId: true,
  businessAccountId: true,
  status: true,
  webhookVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Conexões do tenant (sem secrets). */
export async function getWhatsAppConnections(tenantId: string): Promise<WhatsAppConnectionView[]> {
  return prisma.whatsAppConnection.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: VIEW_SELECT,
  });
}

export async function countWhatsAppConnections(tenantId: string): Promise<number> {
  return prisma.whatsAppConnection.count({ where: { tenantId } });
}

/**
 * A conexão existe? Para os webhooks da Meta (sem sessão): a credencial é
 * o connectionId + verify token/signature — aqui só existência, sem dados.
 * Guarda de formato: IDs que não são UUID (URL pública!) → false, sem
 * estourar erro de cast no Postgres.
 */
export async function connectionExists(connectionId: string): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(connectionId)) {
    return false;
  }
  const connection = await prisma.whatsAppConnection.findUnique({
    where: { id: connectionId },
    select: { id: true },
  });
  return connection !== null;
}

/** Uma conexão — SEMPRE filtrada por tenant (anti-IDOR: B não vê conexão de A). */
export async function getWhatsAppConnection(
  tenantId: string,
  connectionId: string,
): Promise<WhatsAppConnectionView | null> {
  return prisma.whatsAppConnection.findFirst({
    where: { id: connectionId, tenantId },
    select: VIEW_SELECT,
  });
}

export type CreateWhatsAppConnectionInput = {
  tenantId: string;
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
  verifyToken: string;
};

/**
 * Cria a conexão do tenant. Em UMA transação: (1) revalida assinatura
 * ativa, (2) revalida o limite de números do plano assinado, (3) encripta
 * o token, (4) grava. Bloqueado → nada persiste.
 */
export async function createWhatsAppConnection(
  input: CreateWhatsAppConnectionInput,
): Promise<WhatsAppConnectionView> {
  const authSecret = requireAuthSecret();

  const connection = await prisma.$transaction(async (tx) => {
    const subscription = await tx.subscription.findUnique({
      where: { tenantId: input.tenantId },
      include: { plan: true },
    });
    if (subscription === null || !ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
      throw new NoActiveSubscriptionError();
    }

    const limit = (subscription.plan.limits as Record<string, number>).whatsappNumbers ?? 1;
    const count = await tx.whatsAppConnection.count({ where: { tenantId: input.tenantId } });
    if (count >= limit) throw new WhatsAppLimitReachedError(limit);

    return tx.whatsAppConnection.create({
      data: {
        tenantId: input.tenantId,
        phoneNumberId: input.phoneNumberId,
        businessAccountId: input.businessAccountId,
        accessTokenEncrypted: encryptSecret(input.accessToken, authSecret),
        verifyTokenHash: hashVerifyToken(input.verifyToken),
      },
      select: VIEW_SELECT,
    });
  });

  return connection;
}

/**
 * Exclui a conexão — `deleteMany` escopado por tenant: um ID de outro
 * tenant não exclui nada (retorna 0).
 */
export async function deleteWhatsAppConnection(
  tenantId: string,
  connectionId: string,
): Promise<number> {
  const result = await prisma.whatsAppConnection.deleteMany({
    where: { id: connectionId, tenantId },
  });
  return result.count;
}

/**
 * Verificação do webhook da Meta (GET hub.challenge). SEM sessão: a
 * credencial é o par connectionId + verifyToken (comparado por hash).
 * Marca a conexão como ACTIVE na primeira verificação bem-sucedida.
 */
export async function markWebhookVerified(
  connectionId: string,
  verifyToken: string,
): Promise<boolean> {
  const connection = await prisma.whatsAppConnection.findUnique({
    where: { id: connectionId },
    select: { verifyTokenHash: true },
  });
  if (connection === null) return false;

  const matches = hashVerifyToken(verifyToken) === connection.verifyTokenHash;
  if (!matches) return false;

  await prisma.whatsAppConnection.updateMany({
    where: { id: connectionId, status: 'PENDING_VERIFICATION' },
    data: { status: 'ACTIVE', webhookVerifiedAt: new Date() },
  });
  return true;
}

export { recordWebhookEvent, type WebhookSourceName } from '@/lib/webhook-events';
