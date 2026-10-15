// ─── Provider adapter do pipeline de respostas (Fase Evolution) ─────────
// Worker-safe (sem server-only/next/*): importado pelo bundle do worker E
// pelo fallback síncrono do webhook. O pipeline de resposta (reply-core)
// é UM só — aqui só muda COMO o canal carrega e envia:
//
//   Meta       → WhatsAppConnection (token encriptado, Graph API)
//   Evolution  → EvolutionInstance (state CONNECTED, sendText Baileys)
//
// Contrato: `load*ReplyChannel` valida os pré-requisitos DO PROVEDOR
// (existência, estado, token/config) e devolve `{ skip }` para pulos
// silenciosos ou LANÇA quando a falha é retryável (corrida com o webhook,
// Evolution fora do ar) — mesmas regras do fluxo Meta original.

import { prisma } from '@smartatende/database';

import { decryptSecret } from '@/lib/whatsapp/crypto';
import { sendWhatsAppTextMessage } from '@/lib/whatsapp/graph';
import { evolutionSendText, EvolutionApiError } from '@/lib/evolution/evolution-client';

export type ReplyChannel = {
  provider: 'meta' | 'evolution';
  tenantId: string;
  tenantName: string;
  /** Id do canal (connectionId ou instanceId) — o pipeline constrói a
   * chave do rate limit de respostas automáticas por provider. */
  rateLimitId: string;
  /**
   * Envio de texto para `to` (dígitos E.164 sem +). Devolve o id da
   * mensagem no provedor (vira Message.externalId do OUTBOUND). Lança
   * em falha retryável — NUNCA relança depois de enviar.
   */
  send: (to: string, body: string) => Promise<string>;
};

export type ReplyChannelResult = { channel: ReplyChannel } | { skip: string };

/**
 * Canal Meta (fluxo original — passos 1–3 do pipeline antigo movidos
 * para cá sem mudança de comportamento): conexão inexistente é corrida
 * com o webhook (retryável), status ≠ ACTIVE e token expirado/indecifrável
 * são skips silenciosos.
 */
export async function loadMetaReplyChannel(connectionId: string): Promise<ReplyChannelResult> {
  const connection = await prisma.whatsAppConnection.findUnique({
    where: { id: connectionId },
    include: { tenant: { select: { name: true } } },
  });
  if (!connection) {
    throw new Error('Conexão WhatsApp não encontrada para a resposta automática.');
  }
  if (connection.status !== 'ACTIVE') return { skip: 'skip:connection' };

  // Token expirado na Meta (debug_token, Fase 9): a IA para de responder
  // em vez de falhar silenciosa no envio — o painel pede reconexão.
  if (connection.tokenExpiresAt !== null && connection.tokenExpiresAt.getTime() <= Date.now()) {
    console.warn(`[whatsapp] token expirado — resposta pulada (conexão ${connectionId}).`);
    return { skip: 'skip:token-expired' };
  }

  // Token encriptado → decrypt falha-fechada (nunca envia sem token).
  const authSecret = process.env.AUTH_SECRET;
  const accessToken = authSecret
    ? decryptSecret(connection.accessTokenEncrypted, authSecret)
    : null;
  if (!accessToken) return { skip: 'skip:token' };

  return {
    channel: {
      provider: 'meta',
      tenantId: connection.tenantId,
      tenantName: connection.tenant.name,
      rateLimitId: connectionId,
      async send(to, body) {
        const { messageId } = await sendWhatsAppTextMessage({
          accessToken,
          phoneNumberId: connection.phoneNumberId,
          to,
          body,
        });
        return messageId;
      },
    },
  };
}

/**
 * Canal Evolution: instância inexistente é corrida com o webhook
 * (retryável), estado ≠ CONNECTED e servidor não configurado são skips.
 * O envio usa a apikey GLOBAL da Evolution (gerenciamento) — server-side
 * apenas, nunca visível ao client (mesmo contrato do Graph).
 */
export async function loadEvolutionReplyChannel(instanceId: string): Promise<ReplyChannelResult> {
  const instance = await prisma.evolutionInstance.findUnique({
    where: { id: instanceId },
    include: { tenant: { select: { name: true } } },
  });
  if (!instance) {
    throw new Error('Instância Evolution não encontrada para a resposta automática.');
  }
  if (instance.state !== 'CONNECTED') return { skip: 'skip:connection' };

  const baseUrl = process.env.EVOLUTION_API_URL;
  const apikey = process.env.EVOLUTION_API_KEY;
  if (!baseUrl || !apikey) return { skip: 'skip:not-configured' };

  return {
    channel: {
      provider: 'evolution',
      tenantId: instance.tenantId,
      tenantName: instance.tenant.name,
      rateLimitId: instanceId,
      async send(to, body) {
        const payload = await evolutionSendText(baseUrl, apikey, {
          instanceName: instance.instanceName,
          number: to,
          text: body,
        });
        // Resposta de envio: { key: { id }, ... } — id ausente é falha
        // retryável (a mensagem pode nem ter saído).
        const key = (payload as { key?: unknown }).key;
        const messageId = (key as { id?: unknown } | null | undefined)?.id;
        if (typeof messageId !== 'string' || messageId.length === 0) {
          throw new EvolutionApiError(502, 'Resposta de envio da Evolution sem id de mensagem.');
        }
        // Prefixo da instância: o id Baileys não é garantidamente único
        // ENTRE números diferentes — externalId global exige escopo.
        return `ev:${instance.id}:${messageId}`;
      },
    },
  };
}
