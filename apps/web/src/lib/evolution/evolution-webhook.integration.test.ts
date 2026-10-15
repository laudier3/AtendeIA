/**
 * Integração do webhook da Evolution (rota POST /api/webhooks/evolution/
 * [instanceName]): banco REAL, fila MOCKADA (enqueueWhatsAppReply — o
 * worker é testado em separado), Evolution SEMPRE mockada. Contratos:
 * credencial = hash do segredo por instância (401/404 falha-fechada),
 * Contact → Conversation → Message INBOUND com externalId escopado
 * (`ev:<instância>:<id>`), dedup de replay (P2002 + WebhookEvent) sem
 * reprocessar nem reenfileirar, CONNECTION_UPDATE/QRCODE_UPDATED aplicam
 * estado, MESSAGES_UPDATE avança o status de entrega do OUTBOUND pela
 * MESMA âncora do envio, grupos/fromMe/mídia são ack sem processar e
 * NENHUM erro interno derruba o 200 (a Evolution reenviaria non-2xx).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const queueMock = vi.hoisted(() => ({ enqueueWhatsAppReply: vi.fn() }));
vi.mock('@/lib/whatsapp/reply-queue', () => queueMock);

import { prisma } from '@smartatende/database';
import { POST } from '@/app/api/webhooks/evolution/[instanceName]/route';
import { encryptSecret, decryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const SECRET = `webhook-secret-${runId}`;
const INSTANCE_NAME = `st-webhook-${runId}`;
// Telefone SÓ com dígitos: o runId é hex (letras) e o parser do webhook
// exige JID numérico (DM_JID_RE) — deriva dígitos dos char codes.
const WA_ID = `55119${[...runId.replace(/-/g, '')]
  .map((char) => String(char.charCodeAt(0) % 10))
  .join('')
  .slice(0, 7)}`;

let tenantId = '';
let instanceId = '';

const BASE = 'http://localhost/api/webhooks/evolution';

function post(body: string, secret: string | null = SECRET): Request {
  return new Request(`${BASE}/${INSTANCE_NAME}`, {
    method: 'POST',
    headers: secret === null ? {} : { 'x-smartatende-webhook-secret': secret },
    body,
  });
}

function deliver(payload: unknown, secret: string | null = SECRET): Promise<Response> {
  return POST(post(JSON.stringify(payload), secret), {
    params: Promise.resolve({ instanceName: INSTANCE_NAME }),
  });
}

function messagePayload(messageId: string, overrides: Record<string, unknown> = {}) {
  return {
    event: 'MESSAGES_UPSERT',
    instance: INSTANCE_NAME,
    message: {
      key: { remoteJid: `${WA_ID}@s.whatsapp.net`, fromMe: false, id: messageId },
      message: { conversation: 'Olá, quero falar com a IA' },
      pushName: 'Cliente Webhook',
      messageTimestamp: 1700000000,
      ...overrides,
    },
  };
}

async function counts() {
  const [contacts, conversations, messages, events] = await Promise.all([
    prisma.contact.count({ where: { tenantId } }),
    prisma.conversation.count({ where: { tenantId } }),
    prisma.message.count({ where: { conversation: { tenantId } } }),
    prisma.webhookEvent.count({
      where: { source: 'EVOLUTION', externalId: { startsWith: `${instanceId}:` } },
    }),
  ]);
  return { contacts, conversations, messages, events };
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar o QR do webhook.');
  }
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `evo-webhook-${runId}`, name: 'Evolution Webhook Tenant', planId: starter.id },
  });
  tenantId = tenant.id;
  await prisma.subscription.create({ data: { tenantId, planId: starter.id, status: 'ACTIVE' } });

  const instance = await prisma.evolutionInstance.create({
    data: {
      tenantId,
      instanceName: INSTANCE_NAME,
      webhookSecretHash: hashVerifyToken(SECRET),
      state: 'CONNECTED',
      phone: WA_ID,
    },
  });
  instanceId = instance.id;

  queueMock.enqueueWhatsAppReply.mockResolvedValue(true);
});

afterAll(async () => {
  closeRealtimePublisher();
  await prisma.webhookEvent.deleteMany({
    where: { source: 'EVOLUTION', externalId: { startsWith: `${instanceId}:` } },
  });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.$disconnect();
});

describe('autenticação falha-fechada', () => {
  it('sem segredo → 401; segredo forjado → 401; segredo de OUTRA instância na URL → 404', async () => {
    const withoutSecret = await POST(post(JSON.stringify(messagePayload(`sec_${runId}_x`)), null), {
      params: Promise.resolve({ instanceName: INSTANCE_NAME }),
    });
    expect(withoutSecret.status).toBe(401);

    const forged = await POST(
      post(JSON.stringify(messagePayload(`sec_${runId}_x`)), 'segredo-forjado'),
      { params: Promise.resolve({ instanceName: INSTANCE_NAME }) },
    );
    expect(forged.status).toBe(401);

    const otherInstance = await POST(post(JSON.stringify(messagePayload(`sec_${runId}_x`))), {
      params: Promise.resolve({ instanceName: `st-outra-${runId}` }),
    });
    expect(otherInstance.status).toBe(404);

    expect(await counts()).toEqual({ contacts: 0, conversations: 0, messages: 0, events: 0 });
    expect(queueMock.enqueueWhatsAppReply).not.toHaveBeenCalled();
  });

  it('corpo não-JSON → 400', async () => {
    const response = await POST(post('não é json'), {
      params: Promise.resolve({ instanceName: INSTANCE_NAME }),
    });
    expect(response.status).toBe(400);
  });
});

describe('MESSAGES_UPSERT (mensagem do cliente)', () => {
  it('cria Contact → Conversation → Message INBOUND com externalId escopado e enfileira a resposta', async () => {
    const messageId = `wa_ev_${runId}_1`;
    const response = await deliver(messagePayload(messageId));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, messages: 1 });

    expect(await counts()).toEqual({ contacts: 1, conversations: 1, messages: 1, events: 1 });

    const contact = await prisma.contact.findUniqueOrThrow({
      where: { tenantId_phone: { tenantId, phone: WA_ID } },
    });
    expect(contact.name).toBe('Cliente Webhook');

    const conversation = await prisma.conversation.findFirstOrThrow({ where: { tenantId } });
    expect(conversation.evolutionInstanceId).toBe(instanceId);
    expect(conversation.connectionId).toBeNull();

    const message = await prisma.message.findFirstOrThrow({
      where: { conversationId: conversation.id },
    });
    expect(message.direction).toBe('INBOUND');
    expect(message.externalId).toBe(`ev:${instanceId}:${messageId}`);
    expect(conversation.status).toBe('UNREAD'); // mensagem nova → sino

    expect(queueMock.enqueueWhatsAppReply).toHaveBeenCalledTimes(1);
    expect(queueMock.enqueueWhatsAppReply).toHaveBeenCalledWith({
      evolutionInstanceId: instanceId,
      conversationId: conversation.id,
      inboundMessageId: message.id,
    });
  });

  it('replay do MESMO id → ack sem duplicar nada e sem reenfileirar', async () => {
    const messageId = `wa_ev_${runId}_dup`;
    const first = await deliver(messagePayload(messageId));
    expect(await first.json()).toEqual({ received: true, messages: 1 });

    const replay = await deliver(messagePayload(messageId));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, messages: 0 });

    expect(await counts()).toEqual({ contacts: 1, conversations: 1, messages: 2, events: 2 });
    expect(queueMock.enqueueWhatsAppReply).toHaveBeenCalledTimes(2); // 1× (primeiro) + 1× (teste anterior)
  });

  it('grupo, fromMe e mídia → ack sem processar (nenhuma linha nova)', async () => {
    const before = await counts();

    const group = await deliver(
      messagePayload(`wa_ev_${runId}_grp`, {
        key: { remoteJid: '120363000000000000@g.us', fromMe: false, id: `wa_ev_${runId}_grp` },
      }),
    );
    expect(await group.json()).toEqual({ received: true, messages: 0 });

    const fromMe = await deliver(messagePayload(`wa_ev_${runId}_me`, { fromMe: true }));
    expect(await fromMe.json()).toEqual({ received: true, messages: 0 });

    const media = await deliver(
      messagePayload(`wa_ev_${runId}_img`, { message: { imageMessage: { url: 'https://x' } } }),
    );
    expect(await media.json()).toEqual({ received: true, messages: 0 });

    expect(await counts()).toEqual(before);
  });

  it('instância fora de CONNECTED → ack sem processar (corrida com disconnect)', async () => {
    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: { state: 'DISCONNECTED' },
    });
    try {
      const before = await counts();
      const response = await deliver(messagePayload(`wa_ev_${runId}_off`));
      expect(await response.json()).toEqual({ received: true, messages: 0 });
      expect(await counts()).toEqual(before);
    } finally {
      await prisma.evolutionInstance.update({
        where: { id: instanceId },
        data: { state: 'CONNECTED' },
      });
    }
  });

  it('evento desconhecido (sistema) → 200 silencioso', async () => {
    const response = await deliver({ event: 'PRESENCE_UPDATE', instance: INSTANCE_NAME });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
  });
});

describe('CONNECTION_UPDATE e QRCODE_UPDATED', () => {
  it('open conecta (número + limpa o QR); close desconecta e limpa o número', async () => {
    // QR presente (simula instância aguardando scan com QR gravado).
    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: {
        state: 'CONNECTING',
        qrEncrypted: encryptSecret('QR_A_LIMPAR', AUTH_SECRET),
        qrGeneratedAt: new Date(),
        qrCount: 3,
      },
    });

    const open = await deliver({
      event: 'CONNECTION_UPDATE',
      instance: INSTANCE_NAME,
      state: 'open',
      data: { remoteJid: `${WA_ID}@s.whatsapp.net` },
    });
    expect(open.status).toBe(200);

    let row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { id: instanceId } });
    expect(row.state).toBe('CONNECTED');
    expect(row.phone).toBe(WA_ID);
    expect(row.remoteJid).toBe(WA_ID);
    expect(row.qrEncrypted).toBeNull();

    const close = await deliver({
      event: 'CONNECTION_UPDATE',
      instance: INSTANCE_NAME,
      state: 'close',
    });
    expect(close.status).toBe(200);
    row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { id: instanceId } });
    expect(row.state).toBe('DISCONNECTED');
    expect(row.phone).toBeNull();
    expect(row.remoteJid).toBeNull();

    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: { state: 'CONNECTED', phone: WA_ID },
    });
  });

  it('QRCODE_UPDATED grava o QR novo (count maior) ENCRIPTADO; count menor é ignorado', async () => {
    const newer = await deliver({
      event: 'QRCODE_UPDATED',
      instance: INSTANCE_NAME,
      qrcode: { base64: 'QR_NOVO_WEBHOOK', count: 10 },
    });
    expect(newer.status).toBe(200);

    let row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { id: instanceId } });
    expect(row.qrCount).toBe(10);
    expect(row.qrEncrypted).toMatch(/^v1\./);
    expect(row.qrEncrypted).not.toContain('QR_NOVO_WEBHOOK');

    const older = await deliver({
      event: 'QRCODE_UPDATED',
      instance: INSTANCE_NAME,
      qrcode: { base64: 'QR_VELHO', count: 9 },
    });
    expect(older.status).toBe(200);
    row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { id: instanceId } });
    expect(row.qrCount).toBe(10);
  });

  it('2.3.7: qrcode.updated (evento pontuado, data.qrcode, base64 prefixado, SEM count)', async () => {
    // Contrato REAL da v2.3.7: nome do evento em caixa baixa pontuada,
    // payload aninhado em data.qrcode, imagem JÁ com o prefixo data URI
    // (o client montaria o prefixo de novo → imagem em branco) e o
    // webhook NÃO envia count — o dedup é pela própria imagem.
    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: { state: 'CONNECTING', qrEncrypted: null, qrGeneratedAt: null, qrCount: 0 },
    });

    const payload = {
      event: 'qrcode.updated',
      instance: INSTANCE_NAME,
      data: {
        qrcode: { instance: INSTANCE_NAME, base64: 'data:image/png;base64,QR_237_PNG', code: 'x' },
      },
    };
    const first = await deliver(payload);
    expect(first.status).toBe(200);

    let row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { id: instanceId } });
    expect(row.state).toBe('CONNECTING');
    expect(row.qrCount).toBe(1);
    expect(row.qrEncrypted).toMatch(/^v1\./);
    // Grava o base64 CRU (sem prefixo) — o client monta o src data URI.
    expect(decryptSecret(row.qrEncrypted!, AUTH_SECRET)).toBe('QR_237_PNG');

    // Replay do MESMO QR (mesma imagem, sem count): dedup — nada muda.
    const replay = await deliver(payload);
    expect(replay.status).toBe(200);
    const afterReplay = await prisma.evolutionInstance.findUniqueOrThrow({
      where: { id: instanceId },
    });
    expect(afterReplay.qrCount).toBe(1);
    expect(afterReplay.qrEncrypted).toBe(row.qrEncrypted);

    // QR NOVO (outra imagem, sem count): grava e incrementa o local.
    const next = await deliver({
      event: 'qrcode.updated',
      instance: INSTANCE_NAME,
      data: {
        qrcode: {
          instance: INSTANCE_NAME,
          base64: 'data:image/png;base64,QR_237_PNG_2',
          code: 'x',
        },
      },
    });
    expect(next.status).toBe(200);
    row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { id: instanceId } });
    expect(row.qrCount).toBe(2);
    expect(decryptSecret(row.qrEncrypted!, AUTH_SECRET)).toBe('QR_237_PNG_2');

    // Devolve a instância ao estado CONNECTED (testes seguintes assumem).
    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: { state: 'CONNECTED', phone: WA_ID },
    });
  });

  it('2.3.7: connection.update com estado em data.state conecta e limpa o QR', async () => {
    await prisma.evolutionInstance.update({
      where: { id: instanceId },
      data: {
        state: 'CONNECTING',
        qrEncrypted: encryptSecret('QR_237', AUTH_SECRET),
        qrGeneratedAt: new Date(),
        qrCount: 1,
      },
    });

    const open = await deliver({
      event: 'connection.update',
      instance: INSTANCE_NAME,
      data: {
        instance: INSTANCE_NAME,
        state: 'open',
        statusReason: 200,
        remoteJid: `${WA_ID}@s.whatsapp.net`,
      },
    });
    expect(open.status).toBe(200);

    const row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { id: instanceId } });
    expect(row.state).toBe('CONNECTED');
    expect(row.phone).toBe(WA_ID);
    expect(row.qrEncrypted).toBeNull();
  });
});

describe('MESSAGES_UPDATE (status de entrega)', () => {
  it('avança o OUTBOUND pela MESMA âncora do envio (ev:<instância>:<id>) — replay conta 0', async () => {
    const messageId = `wa_ev_${runId}_out`;
    const conversation = await prisma.conversation.findFirstOrThrow({ where: { tenantId } });
    const outbound = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'OUTBOUND',
        body: 'Resposta da IA',
        externalId: `ev:${instanceId}:${messageId}`,
      },
    });

    const payload = {
      event: 'MESSAGES_UPDATE',
      instance: INSTANCE_NAME,
      data: { key: { id: messageId }, messageStatus: 'delivery_ack', messageTimestamp: 1700000100 },
    };
    const first = await deliver(payload);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true, statuses: 1 });

    let row = await prisma.message.findUniqueOrThrow({ where: { id: outbound.id } });
    expect(row.deliveryStatus).toBe('DELIVERED');
    expect(row.deliveredAt).toEqual(new Date(1700000100 * 1000));

    // Replay do mesmo status: monotônico, conta 0 (idempotência natural).
    const replay = await deliver(payload);
    expect(await replay.json()).toEqual({ received: true, statuses: 0 });
    row = await prisma.message.findUniqueOrThrow({ where: { id: outbound.id } });
    expect(row.deliveryStatus).toBe('DELIVERED');
  });
});
