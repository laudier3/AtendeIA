import 'server-only';

import { randomBytes } from 'node:crypto';

import { prisma } from '@smartatende/database';

import {
  evolutionCreateInstance,
  evolutionDeleteInstance,
  evolutionFetchQrCode,
  evolutionLogoutInstance,
  evolutionSetInstanceWebhook,
  EvolutionApiError,
} from '@/lib/evolution/evolution-client';
import { readPlanLimit } from '@/lib/plan-limits';
import {
  parseEvolutionQr,
  type ParsedEvolutionConnection,
  type ParsedEvolutionQr,
} from '@/lib/evolution/evolution-message';
import { ACTIVE_SUBSCRIPTION_STATUSES, NoActiveSubscriptionError } from '@/lib/subscription';
import { encryptSecret, decryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { isUniqueViolation, WhatsAppLimitReachedError } from '@/lib/whatsapp/connection';

/**
 * Service layer das instâncias Evolution (WhatsApp via QR Code — canal
 * ALTERNATIVO à Cloud API da Meta, coexistindo com ela). Regras:
 * - TODA leitura/escrita escopada pelo tenantId da sessão validada
 *   (nunca confiar no frontend — spec §12).
 * - Token da instância e QR gravados apenas ENCRIPTADOS (AES-256-GCM,
 *   chave derivada de AUTH_SECRET); o segredo do webhook só existe como
 *   SHA-256. NADA disso volta ao client — a view é construída aqui.
 * - UMA instância por tenant (@@unique tenantId no schema): corridas de
 *   criação concorrentes caem no P2002 e recuperam a linha vencedora.
 * - A apikey global da Evolution fica em env, server-side apenas — o
 *   client nunca a vê (o CSP também bloqueia chamadas externas).
 * - Recuperação/reconexão é SEMPRE disparada pelo usuário (botão) ou
 *   pelo polling do card aberto — nunca loop automático de reconexão.
 */

/** Evolution API não configurada neste servidor (env ausente). */
export class EvolutionNotConfiguredError extends Error {
  constructor() {
    super(
      'A Evolution API não está configurada neste servidor. Defina EVOLUTION_API_URL e EVOLUTION_API_KEY.',
    );
    this.name = 'EvolutionNotConfiguredError';
  }
}

/** QR do provedor expira em ~1 minuto; tratamos como vencido antes. */
export const EVOLUTION_QR_TTL_MS = 45_000;

/**
 * Cooldown entre chamadas a /instance/connect quando o QR AINDA NÃO foi
 * gerado. Cada GET /instance/connect na Evolution 2.2.3 real REINICIA a
 * tentativa de conexão do Baileys (o ChannelStartupService sobe de novo)
 * — o polling de 5s do card, sem cooldown, mata a sessão antes do QR
 * nascer (observado em produção: startup em loop e count preso em 0).
 * O QR gravado pelo webhook continua sendo servido em TODO poll: o
 * cooldown poupa apenas a chamada ao provedor, não a leitura.
 */
const QR_FETCH_COOLDOWN_MS = 30_000;
const lastQrFetchAt = new Map<string, number>();

/** Zera o cooldown (testes/operação — um poll extra no pior caso). */
export function resetQrFetchCooldown(): void {
  lastQrFetchAt.clear();
}

/** Estados em que o QR pode (re)aparecer: aguardando scan ou desconectado. */
const QR_REFRESHABLE_STATES = ['CONNECTING', 'DISCONNECTED'] as const;

type EvolutionConfig = { baseUrl: string; apikey: string };

/** Config da Evolution (env) — null = integração desabilitada no servidor. */
export function evolutionConfig(): EvolutionConfig | null {
  const baseUrl = process.env.EVOLUTION_API_URL;
  const apikey = process.env.EVOLUTION_API_KEY;
  if (!baseUrl || !apikey) return null;
  return { baseUrl, apikey };
}

export function isEvolutionConfigured(): boolean {
  return evolutionConfig() !== null;
}

function requireAuthSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) {
    throw new Error(
      'AUTH_SECRET não está configurada no servidor — não é possível encriptar dados da Evolution.',
    );
  }
  return secret;
}

/** View SEM secrets: o client vê estado/número, nunca token/QR cru. */
export type EvolutionInstanceView = {
  id: string;
  instanceName: string;
  state: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';
  /** Número E.164 sem + conectado — só preenchido quando CONNECTED. */
  phone: string | null;
  name: string | null;
  lastError: string | null;
  qrGeneratedAt: Date | null;
  qrCount: number;
  createdAt: Date;
  updatedAt: Date;
};

const VIEW_SELECT = {
  id: true,
  instanceName: true,
  state: true,
  phone: true,
  name: true,
  lastError: true,
  qrGeneratedAt: true,
  qrCount: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Instância do tenant (anti-IDOR: sempre filtrada por tenantId). */
export async function getEvolutionInstance(
  tenantId: string,
): Promise<EvolutionInstanceView | null> {
  return prisma.evolutionInstance.findUnique({ where: { tenantId }, select: VIEW_SELECT });
}

/** Nome ÚNICO da instância: prefixo + slug + aleatório (nunca colide entre tenants). */
function buildInstanceName(slug: string): string {
  const clean =
    slug
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'tenant';
  return `st-${clean}-${randomBytes(3).toString('hex')}`;
}

/** URL pública do webhook desta instância (APP_URL validada no boot). */
function webhookUrlFor(instanceName: string): string {
  const base = (process.env.APP_URL ?? '').replace(/\/+$/, '');
  return `${base}/api/webhooks/evolution/${instanceName}`;
}

type EvolutionInstanceRow = {
  id: string;
  tenantId: string;
  instanceName: string;
  tokenEncrypted: string | null;
  qrEncrypted: string | null;
  qrGeneratedAt: Date | null;
  qrCount: number;
  state: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';
};

/** Linha completa da instância do tenant (só server-side; secrets nunca
 * saem desta camada — as views são construídas com VIEW_SELECT). */
async function getInstanceRow(tenantId: string): Promise<EvolutionInstanceRow | null> {
  return prisma.evolutionInstance.findUnique({ where: { tenantId } });
}

/**
 * Busca o QR atual na Evolution e persiste ENCRIPTADO. Atualiza também o
 * estado para CONNECTING (pedir QR é parte da reconexão) e limpa o erro.
 * Se a Evolution devolver 404 (instância sumiu do servidor), marca ERROR
 * e relança o erro para o caller decidir (recriar ou avisar).
 * Devolve null quando o QR AINDA não foi gerado (Baileys conectando —
 * /instance/connect real responde `{count: 0}` sem imagem): o caller
 * mantém o estado CONNECTING e o polling tenta de novo — NÃO é erro.
 */
async function fetchAndStoreQr(
  config: EvolutionConfig,
  authSecret: string,
  instance: EvolutionInstanceRow,
): Promise<{ base64: string; count: number; generatedAt: Date } | null> {
  // Marca ANTES da chamada: todo caminho que fala com /instance/connect
  // (clique do usuário ou polling) conta para o cooldown do poll seguinte.
  lastQrFetchAt.set(instance.tenantId, Date.now());

  let payload: unknown;
  try {
    payload = await evolutionFetchQrCode(config.baseUrl, config.apikey, instance.instanceName);
  } catch (error) {
    if (error instanceof EvolutionApiError && error.status === 404) {
      await prisma.evolutionInstance.update({
        where: { id: instance.id },
        data: { state: 'ERROR', lastError: 'Instância não encontrada no servidor da Evolution.' },
      });
    }
    throw error;
  }

  // O formato real varia por versão: o webhook aninha em `qrcode` (2.2.x)
  // ou `data.qrcode` (2.3.7); /instance/connect responde base64+count NO
  // TOPO — e a 2.3.7 entrega a imagem JÁ com o prefixo data URI. O parser
  // único aceita os três formatos e normaliza o base64 (defensivo — o
  // payload do provedor nunca é confiável).
  const parsed = parseEvolutionQr(payload);
  if (!parsed) {
    // QR ainda não nasceu: mantém CONNECTING sem erro e sem QR gravado.
    await prisma.evolutionInstance.update({
      where: { id: instance.id },
      data: { state: 'CONNECTING', lastError: null },
    });
    return null;
  }

  // Sem count (não esperado no connect, mas tolerado): incrementa o local.
  const count = parsed.count ?? instance.qrCount + 1;

  const generatedAt = new Date();
  await prisma.evolutionInstance.update({
    where: { id: instance.id },
    data: {
      qrEncrypted: encryptSecret(parsed.base64, authSecret),
      qrGeneratedAt: generatedAt,
      qrCount: count,
      state: 'CONNECTING',
      lastError: null,
    },
  });
  return { base64: parsed.base64, count, generatedAt };
}

export type EvolutionQrView = { base64: string; count: number; generatedAt: Date };

/**
 * Cria (ou recupera) a instância Evolution do tenant e devolve a view.
 * É o ponto único de CONEXÃO/RECONEXÃO — sempre disparado pelo usuário:
 * - sem linha → cria no banco (transação com assinatura + limite do plano
 *   compartilhado com a Meta) e cria na Evolution pedindo o QR;
 * - linha existe e está CONNECTED → devolve a view (nada a fazer);
 * - linha existe e NÃO está conectada → busca QR novo; se a instância
 *   sumiu da Evolution (404), recria remota com o MESMO nome e novo token
 *   (e reconfigura o webhook — reforço idempotente).
 * Corrida de criação: P2002 no tenantId → outra requisição venceu, a
 * linha dela é devolvida (nunca duas instâncias por tenant).
 */
export async function connectEvolutionInstance(tenantId: string): Promise<EvolutionInstanceView> {
  const config = evolutionConfig();
  if (!config) throw new EvolutionNotConfiguredError();
  const authSecret = requireAuthSecret();

  const existing = await getInstanceRow(tenantId);
  if (existing) {
    if (existing.state === 'CONNECTED') {
      return (await prisma.evolutionInstance.findUnique({
        where: { tenantId },
        select: VIEW_SELECT,
      }))!;
    }
    // Reconexão: reafirma o webhook (idempotente — corrige instâncias
    // criadas com config antiga; o segredo RODA a cada reconexão) e
    // tenta o QR; 404 → recria remota.
    try {
      await reassertInstanceWebhook(config, authSecret, existing);
      await fetchAndStoreQr(config, authSecret, existing);
      return (await prisma.evolutionInstance.findUnique({
        where: { tenantId },
        select: VIEW_SELECT,
      }))!;
    } catch (error) {
      if (!(error instanceof EvolutionApiError && error.status === 404)) throw error;
      await recreateRemoteInstance(config, authSecret, existing);
      await fetchAndStoreQr(config, authSecret, existing);
      return (await prisma.evolutionInstance.findUnique({
        where: { tenantId },
        select: VIEW_SELECT,
      }))!;
    }
  }

  // Primeira conexão: gerar segredos e criar a linha em transação com o
  // gate de assinatura/limite (autorização real sempre no backend).
  const instanceToken = randomBytes(24).toString('base64url');
  const webhookSecret = randomBytes(24).toString('base64url');

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { slug: true },
  });
  if (!tenant) throw new Error('Tenant não encontrado para a instância Evolution.');
  const instanceName = buildInstanceName(tenant.slug);

  let instanceId: string;
  try {
    const created = await prisma.$transaction(async (tx) => {
      const subscription = await tx.subscription.findUnique({
        where: { tenantId },
        include: { plan: true },
      });
      if (subscription === null || !ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
        throw new NoActiveSubscriptionError();
      }

      // Limite COMPARTILHADO com a Meta (whatsappNumbers do plano): o
      // tenant não ganha número extra por trocar de canal.
      const limit = readPlanLimit(subscription.plan.limits, 'whatsappNumbers');
      const metaCount = await tx.whatsAppConnection.count({ where: { tenantId } });
      const evolutionCount = await tx.evolutionInstance.count({ where: { tenantId } });
      if (metaCount + evolutionCount >= limit)
        throw new WhatsAppLimitReachedError(limit, subscription.plan.code);

      return tx.evolutionInstance.create({
        data: {
          tenantId,
          instanceName,
          tokenEncrypted: encryptSecret(instanceToken, authSecret),
          webhookSecretHash: hashVerifyToken(webhookSecret),
          state: 'CONNECTING',
        },
        select: { id: true },
      });
    });
    instanceId = created.id;
  } catch (error) {
    // Corrida: outra requisição criou a instância deste tenant — devolve
    // a linha vencedora em vez de falhar (espec: sem duplicatas).
    if (isUniqueViolation(error)) {
      const winner = await prisma.evolutionInstance.findUnique({
        where: { tenantId },
        select: VIEW_SELECT,
      });
      if (winner) return winner;
    }
    throw error;
  }

  const instance: EvolutionInstanceRow = {
    id: instanceId,
    tenantId,
    instanceName,
    tokenEncrypted: encryptSecret(instanceToken, authSecret),
    qrEncrypted: null,
    qrGeneratedAt: null,
    qrCount: 0,
    state: 'CONNECTING',
  };

  // Criação remota + QR. Falha (rede/5xx) marca ERROR com mensagem
  // sanitizada — o usuário re-tenta pelo botão; nada roda sozinho.
  try {
    await evolutionCreateInstance(config.baseUrl, config.apikey, {
      instanceName,
      instanceToken,
      webhookSecret,
      webhookUrl: webhookUrlFor(instanceName),
    });
    await evolutionSetInstanceWebhook(config.baseUrl, config.apikey, {
      instanceName,
      webhookSecret,
      webhookUrl: webhookUrlFor(instanceName),
    });
    await fetchAndStoreQr(config, authSecret, instance);
  } catch (error) {
    const message =
      error instanceof EvolutionApiError
        ? error.message
        : 'Falha ao criar a instância na Evolution API.';
    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: { state: 'ERROR', lastError: message.slice(0, 300) },
    });
    throw error;
  }

  return (await prisma.evolutionInstance.findUnique({
    where: { tenantId },
    select: VIEW_SELECT,
  }))!;
}

/**
 * Recria a instância NO SERVIDOR Evolution com o mesmo nome (a linha do
 * banco permanece) e novo token + webhook. Usada quando a Evolution
 * perdeu a instância (404 no QR) — reconexão manual do usuário.
 */
async function recreateRemoteInstance(
  config: EvolutionConfig,
  authSecret: string,
  instance: EvolutionInstanceRow,
): Promise<void> {
  const instanceToken = randomBytes(24).toString('base64url');
  const webhookSecret = randomBytes(24).toString('base64url');
  await evolutionCreateInstance(config.baseUrl, config.apikey, {
    instanceName: instance.instanceName,
    instanceToken,
    webhookSecret,
    webhookUrl: webhookUrlFor(instance.instanceName),
  });
  await evolutionSetInstanceWebhook(config.baseUrl, config.apikey, {
    instanceName: instance.instanceName,
    webhookSecret,
    webhookUrl: webhookUrlFor(instance.instanceName),
  });
  await prisma.evolutionInstance.update({
    where: { id: instance.id },
    data: {
      tokenEncrypted: encryptSecret(instanceToken, authSecret),
      webhookSecretHash: hashVerifyToken(webhookSecret),
      state: 'CONNECTING',
      lastError: null,
    },
  });
}

/**
 * Reafirma a config do webhook na Evolution com um segredo NOVO (rotação —
 * o segredo antigo não é recuperável do banco, só o hash). Corrige
 * instâncias criadas com config antiga (ex.: byEvents true, que faz a
 * Evolution appendar o sufixo do evento na URL e dá 404 na rota única).
 */
async function reassertInstanceWebhook(
  config: EvolutionConfig,
  authSecret: string,
  instance: EvolutionInstanceRow,
): Promise<void> {
  const webhookSecret = randomBytes(24).toString('base64url');
  await evolutionSetInstanceWebhook(config.baseUrl, config.apikey, {
    instanceName: instance.instanceName,
    webhookSecret,
    webhookUrl: webhookUrlFor(instance.instanceName),
  });
  await prisma.evolutionInstance.update({
    where: { id: instance.id },
    data: { webhookSecretHash: hashVerifyToken(webhookSecret) },
  });
}

/**
 * QR atual para o painel, com refresh preguiçoso: se a instância está em
 * estado que aceita QR (CONNECTING/DISCONNECTED) e o QR guardado venceu
 * (ou não existe), busca um novo NA HORA. `force` ignora o TTL (botão
 * "Gerar novo QR"). Nunca devolve QR de instância conectada/erro.
 */
export async function getEvolutionQr(
  tenantId: string,
  options: { force?: boolean } = {},
): Promise<{ instance: EvolutionInstanceView | null; qr: EvolutionQrView | null }> {
  const instance = await getInstanceRow(tenantId);
  if (!instance) return { instance: null, qr: null };

  if (QR_REFRESHABLE_STATES.includes(instance.state as (typeof QR_REFRESHABLE_STATES)[number])) {
    const age = instance.qrGeneratedAt
      ? Date.now() - instance.qrGeneratedAt.getTime()
      : Number.POSITIVE_INFINITY;
    if (options.force || instance.qrEncrypted === null || age >= EVOLUTION_QR_TTL_MS) {
      // Cooldown SÓ no caso sem-QR-gravado: cada connect reinicia a sessão
      // do Baileys na Evolution real (churn mata o QR antes de nascer).
      // Com QR já gravado, o TTL já limita a cadência ao ritmo de
      // expiração do QR — refresh esperado, sem cooldown. `force` ignora.
      const noQrYet = instance.qrEncrypted === null;
      const last = lastQrFetchAt.get(tenantId) ?? 0;
      const throttled = noQrYet && !options.force && Date.now() - last < QR_FETCH_COOLDOWN_MS;
      if (!throttled) {
        const config = evolutionConfig();
        if (config) {
          try {
            await fetchAndStoreQr(config, requireAuthSecret(), instance);
          } catch (error) {
            // Evolution fora do ar: devolve o QR antigo (se houver) e o
            // client mostra o aviso — nunca derruba o polling com 500.
            console.warn('[evolution] falha ao atualizar QR (mantendo o atual):', error);
          }
        }
      }
    }
  }

  const current = await prisma.evolutionInstance.findUnique({
    where: { tenantId },
    select: { ...VIEW_SELECT, qrEncrypted: true },
  });
  if (!current) return { instance: null, qr: null };

  let qr: EvolutionQrView | null = null;
  if (current.qrEncrypted && current.qrGeneratedAt) {
    const base64 = decryptSecret(current.qrEncrypted, requireAuthSecret());
    if (base64) qr = { base64, count: current.qrCount, generatedAt: current.qrGeneratedAt };
  }

  const view: EvolutionInstanceView = {
    id: current.id,
    instanceName: current.instanceName,
    state: current.state,
    phone: current.phone,
    name: current.name,
    lastError: current.lastError,
    qrGeneratedAt: current.qrGeneratedAt,
    qrCount: current.qrCount,
    createdAt: current.createdAt,
    updatedAt: current.updatedAt,
  };
  return { instance: view, qr };
}

// ─── Aplicação de eventos do webhook (sem sessão: a credencial é o segredo) ──

/** Instância pelo HASH do segredo do webhook (comparação por hash — o
 * hash É a credencial, mesmo padrão do verify token da Meta). */
export async function getEvolutionInstanceForWebhook(secret: string | null): Promise<{
  id: string;
  tenantId: string;
  instanceName: string;
  state: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';
} | null> {
  if (!secret || secret.length === 0) return null;
  const instance = await prisma.evolutionInstance.findUnique({
    where: { webhookSecretHash: hashVerifyToken(secret) },
    select: { id: true, tenantId: true, instanceName: true, state: true },
  });
  return instance;
}

/** CONNECTION_UPDATE: espelha o estado real do WhatsApp Web. */
export async function applyEvolutionConnectionUpdate(
  instanceId: string,
  parsed: ParsedEvolutionConnection,
): Promise<void> {
  if (parsed.state === 'CONNECTED') {
    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: {
        state: 'CONNECTED',
        ...(parsed.remoteJid ? { remoteJid: parsed.remoteJid, phone: parsed.remoteJid } : {}),
        lastError: null,
        // Conectado: o QR perde o sentido (e a validade) — some do banco.
        qrEncrypted: null,
        qrGeneratedAt: null,
      },
    });
    return;
  }
  if (parsed.state === 'CONNECTING') {
    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: { state: 'CONNECTING', lastError: null },
    });
    return;
  }
  await prisma.evolutionInstance.update({
    where: { id: instanceId },
    data: { state: 'DISCONNECTED', remoteJid: null, phone: null, lastError: null },
  });
}

/** QRCODE_UPDATED / qrcode.updated: grava o QR NOVO. Com `count`, só
 * aceita count MAIOR que o guardado (QR antigo nunca sobrescreve novo);
 * sem `count` (o webhook da 2.3.7 não envia), o dedup é pela própria
 * imagem (decrypt + comparação) e o contador local incrementa. */
export async function applyEvolutionQrUpdate(
  instanceId: string,
  parsed: ParsedEvolutionQr,
): Promise<void> {
  const authSecret = process.env.AUTH_SECRET;
  if (!authSecret) return; // sem chave não há como persistir — falha-fechada

  const current = await prisma.evolutionInstance.findUnique({
    where: { id: instanceId },
    select: { qrCount: true, qrEncrypted: true },
  });
  if (!current) return;

  if (parsed.count === null) {
    // 2.3.7: count ausente — dedup pela imagem já gravada (se houver).
    const storedBase64 = current.qrEncrypted
      ? decryptSecret(current.qrEncrypted, authSecret)
      : null;
    if (storedBase64 === parsed.base64) return; // mesmo QR, nada a fazer
  } else if (current.qrCount >= parsed.count) {
    return; // QR antigo/repetido — nunca regride
  }

  await prisma.evolutionInstance.update({
    where: { id: instanceId },
    data: {
      qrEncrypted: encryptSecret(parsed.base64, authSecret),
      qrGeneratedAt: new Date(),
      qrCount: parsed.count ?? current.qrCount + 1,
      state: 'CONNECTING',
      lastError: null,
    },
  });
}

/**
 * Desconecta (logout do WhatsApp Web) a instância do tenant. O logout
 * mantém a instância viva na Evolution — reconectar gera QR novo.
 * 404 = já não está logada: considera desconectado do mesmo jeito.
 */
export async function disconnectEvolutionInstance(tenantId: string): Promise<boolean> {
  const instance = await prisma.evolutionInstance.findUnique({
    where: { tenantId },
    select: { id: true, instanceName: true },
  });
  if (!instance) return false;

  const config = evolutionConfig();
  if (config) {
    try {
      await evolutionLogoutInstance(config.baseUrl, config.apikey, instance.instanceName);
    } catch (error) {
      if (!(error instanceof EvolutionApiError && error.status === 404)) {
        const message =
          error instanceof EvolutionApiError
            ? error.message
            : 'Falha ao desconectar na Evolution API.';
        await prisma.evolutionInstance.update({
          where: { id: instance.id },
          data: { lastError: message.slice(0, 300) },
        });
        throw error;
      }
    }
  }

  await prisma.evolutionInstance.update({
    where: { id: instance.id },
    data: {
      state: 'DISCONNECTED',
      remoteJid: null,
      phone: null,
      name: null,
      lastError: null,
      qrEncrypted: null,
      qrGeneratedAt: null,
    },
  });
  return true;
}

/**
 * Apaga a instância do tenant: tenta a exclusão remota (best effort) e
 * remove a linha local SEMPRE — a remoção da integração não pode ficar
 * presa a uma Evolution fora do ar (a exclusão remota é reexecutada pelo
 * próprio servidor Evolution via retenção). deleteMany escopado: ID de
 * outro tenant não exclui nada.
 */
export async function deleteEvolutionInstance(tenantId: string): Promise<number> {
  const instance = await prisma.evolutionInstance.findUnique({
    where: { tenantId },
    select: { id: true, instanceName: true },
  });
  if (!instance) return 0;

  const config = evolutionConfig();
  if (config) {
    try {
      await evolutionDeleteInstance(config.baseUrl, config.apikey, instance.instanceName);
    } catch (error) {
      // Best effort: rede/5xx não bloqueia a remoção local.
      console.warn('[evolution] falha ao apagar instância remota:', error);
    }
  }

  const result = await prisma.evolutionInstance.deleteMany({
    where: { id: instance.id, tenantId },
  });
  return result.count;
}
