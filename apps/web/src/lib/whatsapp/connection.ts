import 'server-only';

import { randomBytes } from 'node:crypto';

import { prisma } from '@smartatende/database';

import { encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { extractWabaPhonePairs } from '@/lib/whatsapp/inbound-core';
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  NoActiveSubscriptionError,
  planLimitHint,
} from '@/lib/subscription';
import { readPlanLimit } from '@/lib/plan-limits';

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
  constructor(limit: number, planCode?: string | null) {
    const hint = planLimitHint(planCode);
    super(
      `Seu plano permite no máximo ${limit} ${limit === 1 ? 'número de WhatsApp conectado' : 'números de WhatsApp conectados'}. ${hint}`.trim(),
    );
    this.name = 'WhatsAppLimitReachedError';
  }
}

/** P2002 = violação de unicidade — mesmo número conectado 2× pelo tenant. */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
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
  /** Nome amigável do número (descoberto no Graph) — null se ausente. */
  displayName: string | null;
  /** Telefone amigável do número — null se ausente. */
  phone: string | null;
  status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'PAUSED';
  webhookVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** Só para EXIBIR o token de verificação (a Meta exige colar na config
   * manual). Encriptado — a página desencripta server-side. */
  verifyTokenEncrypted: string | null;
  /** Expiração do access token na Meta (debug_token) — null se não
   * expira ou desconhecida. Não é secret: o painel usa para avisar
   * "token expirado, reconecte". */
  tokenExpiresAt: Date | null;
};

// Seleção SEM o access token: o token encriptado de ACESSO nunca sai
// desta camada (spec §31). O verify token encriptado sai de propósito —
// é credencial de handshake que o dono da conexão cola no painel da Meta.
const VIEW_SELECT = {
  id: true,
  phoneNumberId: true,
  businessAccountId: true,
  displayName: true,
  phone: true,
  status: true,
  webhookVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
  verifyTokenEncrypted: true,
  tokenExpiresAt: true,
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

export type WhatsAppWebhookConnection = {
  id: string;
  tenantId: string;
  phoneNumberId: string;
  status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'PAUSED';
};

/**
 * Conexão para o webhook da Meta (sem sessão): só o essencial — nunca
 * secrets. Mesmo guarda de UUID de `connectionExists` (URL pública).
 */
export async function getWhatsAppWebhookConnection(
  connectionId: string,
): Promise<WhatsAppWebhookConnection | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(connectionId)) {
    return null;
  }
  return prisma.whatsAppConnection.findUnique({
    where: { id: connectionId },
    select: { id: true, tenantId: true, phoneNumberId: true, status: true },
  });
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
  /** Nome/telefone amigáveis (descobertos no Graph) — opcionais. */
  displayName?: string;
  phone?: string;
};

export type CreatedWhatsAppConnection = WhatsAppConnectionView & {
  /** Token de verificação GERADO (Fase 7) — devolvido uma única vez para
   * exibir/copiar e configurar o webhook automático. Nunca sai em
   * getWhatsAppConnections. */
  verifyToken: string;
};

/**
 * Cria a conexão do tenant. Em UMA transação: (1) revalida assinatura
 * ativa, (2) revalida o limite de números do plano assinado, (3) GERA o
 * token de verificação (não há mais campo no formulário — Fase 7), (4)
 * encripta os secrets, (5) grava. Bloqueado → nada persiste.
 */
export async function createWhatsAppConnection(
  input: CreateWhatsAppConnectionInput,
): Promise<CreatedWhatsAppConnection> {
  const authSecret = requireAuthSecret();

  // Base64url de 24 bytes: 32 caracteres aleatórios — forte o bastante
  // para o handshake do webhook e curto o bastante para colar na Meta.
  const verifyToken = randomBytes(24).toString('base64url');

  const connection = await prisma.$transaction(async (tx) => {
    const subscription = await tx.subscription.findUnique({
      where: { tenantId: input.tenantId },
      include: { plan: true },
    });
    if (subscription === null || !ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
      throw new NoActiveSubscriptionError();
    }

    const limit = readPlanLimit(subscription.plan.limits, 'whatsappNumbers');
    const count = await tx.whatsAppConnection.count({ where: { tenantId: input.tenantId } });
    if (count >= limit) throw new WhatsAppLimitReachedError(limit, subscription.plan.code);

    return tx.whatsAppConnection.create({
      data: {
        tenantId: input.tenantId,
        phoneNumberId: input.phoneNumberId,
        businessAccountId: input.businessAccountId,
        accessTokenEncrypted: encryptSecret(input.accessToken, authSecret),
        verifyTokenHash: hashVerifyToken(verifyToken),
        verifyTokenEncrypted: encryptSecret(verifyToken, authSecret),
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
      },
      select: VIEW_SELECT,
    });
  });

  return { ...connection, verifyToken };
}

/**
 * Auto-cura do businessAccountId a partir do webhook da Meta: `entry[].id`
 * do payload É o id real da conta WABA. Conexões salvas com id errado
 * (causa real de campanhas mortas — o envio pré-valida templates no WABA
 * e um id inválido derrubava o job com FALHA_INTERNA) são corrigidas com
 * o valor que a própria Meta informa, casado pelo phone_number_id do
 * metadata. Só ids numéricos; nunca lança (o caller loga).
 */
export async function healConnectionWabaIds(body: unknown): Promise<number> {
  const pairs = extractWabaPhonePairs(body);
  let healed = 0;
  for (const { wabaId, phoneNumberId } of pairs) {
    const result = await prisma.whatsAppConnection.updateMany({
      where: { phoneNumberId, businessAccountId: { not: wabaId } },
      data: { businessAccountId: wabaId },
    });
    healed += result.count;
  }
  return healed;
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

/**
 * Estado de expiração do token para o card do painel. `now` injetável
 * (teste) com default impuro FORA do componente — o React Compiler não
 * aceita Date.now() durante o render.
 */
export type WhatsAppTokenExpiryState = 'expired' | 'expiring-soon' | 'ok';

export function tokenExpiryState(
  tokenExpiresAt: Date | null,
  now: number = Date.now(),
): WhatsAppTokenExpiryState {
  if (tokenExpiresAt === null) return 'ok';
  const at = tokenExpiresAt.getTime();
  if (at <= now) return 'expired';
  if (at <= now + 7 * 24 * 60 * 60_000) return 'expiring-soon';
  return 'ok';
}

/**
 * Grava a expiração real do token (debug_token, Fase 9). Chamado logo
 * após criar a conexão quando o servidor tem as credenciais do app —
 * falha do caller ao consultar a Meta NÃO chama aqui (não inventamos
 * data). connectionId é gerado no servidor: sem escopo de tenant.
 */
export async function updateWhatsAppTokenExpiry(
  connectionId: string,
  expiresAt: Date,
): Promise<void> {
  await prisma.whatsAppConnection.updateMany({
    where: { id: connectionId },
    data: { tokenExpiresAt: expiresAt },
  });
}

export { recordWebhookEvent, type WebhookSourceName } from '@/lib/webhook-events';
