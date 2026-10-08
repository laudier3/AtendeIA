/**
 * Handler do webhook da WhatsApp Cloud API (Fase 4): GET de verificação
 * (hub.challenge) e POST de eventos com assinatura HMAC construída
 * localmente (como a Meta faz), banco REAL e sem rede. Falha-fechada,
 * idempotência de reenvio, transformação em Contact/Conversation/Message,
 * enfileiramento da resposta e fallback síncrono com fetch MOCKADO
 * (nunca graph.facebook.com real).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * Mocks: apenas `server-only` (não-React) e `reply-queue` (a fila real
 * pertence ao worker de teste — enfileirar aqui poluiria a fila viva).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/whatsapp/reply-queue', () => ({
  enqueueWhatsAppReply: vi.fn(),
}));

import { prisma } from '@smartatende/database';
import { GET, POST } from '@/app/api/webhooks/whatsapp/[connectionId]/route';
import { encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { previewFromBody } from '@/lib/whatsapp/inbound-core';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';
import { enqueueWhatsAppReply } from '@/lib/whatsapp/reply-queue';

const runId = randomUUID().slice(0, 8);
const VERIFY_TOKEN = `verify-${runId}`;
const APP_SECRET = process.env.WHATSAPP_APP_SECRET ?? '';
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const PHONE_NUMBER_ID = `55${runId.slice(0, 6)}9999`;

let tenantId = '';
let connectionId = '';
const messageIds: string[] = [];

type TestMessage = { id: string; from?: string; type?: string; body?: string };

function makePayload(
  messages: TestMessage[],
  opts: { phoneNumberId?: string; contactName?: string } = {},
) {
  const from = messages[0]?.from ?? '5511987654321';
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'entry-1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '5511999999999',
                phone_number_id: opts.phoneNumberId ?? PHONE_NUMBER_ID,
              },
              contacts: [{ profile: { name: opts.contactName ?? 'Maria Cliente' }, wa_id: from }],
              messages: messages.map((message) => ({
                from: message.from ?? from,
                id: message.id,
                timestamp: '1700000000',
                type: message.type ?? 'text',
                ...(message.type === 'image'
                  ? { image: { id: 'img-1' } }
                  : { text: { body: message.body ?? 'Olá, tudo bem?' } }),
              })),
            },
          },
        ],
      },
    ],
  });
}

function sign(body: string) {
  const digest = createHmac('sha256', APP_SECRET).update(body, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

function getRequest(url: string) {
  return new Request(url);
}

function postRequest(url: string, body: string, signature?: string) {
  return new Request(url, {
    method: 'POST',
    headers: signature ? { 'x-hub-signature-256': signature } : {},
    body,
  });
}

/** Aguarda o fallback síncrono (fire-and-forget) persistir o OUTBOUND. */
async function waitForOutbound(conversationId: string, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await prisma.message.count({
      where: { conversationId, direction: 'OUTBOUND' },
    });
    if (count > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

beforeAll(async () => {
  if (!APP_SECRET || !AUTH_SECRET) {
    throw new Error(
      'WHATSAPP_APP_SECRET/AUTH_SECRET ausentes no .env — necessárias para o webhook do WhatsApp.',
    );
  }
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `wa-hook-${runId}`, name: 'WA Webhook Tenant', planId: starter.id },
  });
  tenantId = tenant.id;

  await prisma.subscription.create({
    data: { tenantId, planId: starter.id, status: 'ACTIVE' },
  });

  const connection = await prisma.whatsAppConnection.create({
    data: {
      tenantId,
      phoneNumberId: PHONE_NUMBER_ID,
      businessAccountId: `12${runId.slice(0, 6)}9999`,
      accessTokenEncrypted: encryptSecret(`EAAG-${runId}`, AUTH_SECRET),
      verifyTokenHash: hashVerifyToken(VERIFY_TOKEN),
    },
  });
  connectionId = connection.id;
});

afterAll(async () => {
  closeRealtimePublisher();
  await prisma.webhookEvent.deleteMany({ where: { externalId: { in: messageIds } } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } }); // cascade: contatos/conversas/mensagens/agente
  await prisma.$disconnect();
});

const BASE = 'http://localhost/api/webhooks/whatsapp';

describe('GET (verificação hub.challenge)', () => {
  it('token certo → 200 com o challenge e conexão vira ACTIVE', async () => {
    const url = `${BASE}/${connectionId}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=challenge-123`;
    const response = await GET(getRequest(url), { params: Promise.resolve({ connectionId }) });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('challenge-123');

    const row = await prisma.whatsAppConnection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(row.status).toBe('ACTIVE');
    expect(row.webhookVerifiedAt).not.toBeNull();
  });

  it('verificação repetida continua 200 (idempotente)', async () => {
    const url = `${BASE}/${connectionId}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=challenge-456`;
    expect((await GET(getRequest(url), { params: Promise.resolve({ connectionId }) })).status).toBe(
      200,
    );
  });

  it('token errado → 403 e conexão NÃO muda de estado', async () => {
    await prisma.whatsAppConnection.update({
      where: { id: connectionId },
      data: { status: 'PENDING_VERIFICATION', webhookVerifiedAt: null },
    });
    const url = `${BASE}/${connectionId}?hub.mode=subscribe&hub.verify_token=token-errado&hub.challenge=abc`;
    expect((await GET(getRequest(url), { params: Promise.resolve({ connectionId }) })).status).toBe(
      403,
    );

    const row = await prisma.whatsAppConnection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(row.status).toBe('PENDING_VERIFICATION');
  });

  it('mode inválido ou parâmetros ausentes → 400', async () => {
    const badMode = `${BASE}/${connectionId}?hub.mode=unsubscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=abc`;
    expect(
      (await GET(getRequest(badMode), { params: Promise.resolve({ connectionId }) })).status,
    ).toBe(400);

    const missing = `${BASE}/${connectionId}?hub.mode=subscribe`;
    expect(
      (await GET(getRequest(missing), { params: Promise.resolve({ connectionId }) })).status,
    ).toBe(400);
  });

  it('conexão inexistente → 404', async () => {
    const missingId = randomUUID();
    const url = `${BASE}/${missingId}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=abc`;
    expect(
      (await GET(getRequest(url), { params: Promise.resolve({ connectionId: missingId }) })).status,
    ).toBe(404);
  });

  it('connectionId malformado (URL pública) → 404, nunca 500', async () => {
    const url = `${BASE}/nao-e-uuid?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=abc`;
    expect(
      (await GET(getRequest(url), { params: Promise.resolve({ connectionId: 'nao-e-uuid' }) }))
        .status,
    ).toBe(404);
  });
});

describe('POST (eventos com X-Hub-Signature-256)', () => {
  beforeAll(async () => {
    vi.mocked(enqueueWhatsAppReply).mockResolvedValue(true);
    await prisma.whatsAppConnection.update({
      where: { id: connectionId },
      data: { status: 'ACTIVE', webhookVerifiedAt: new Date() },
    });
  });

  it('assinatura válida → Contact/Conversa/Message criados; reenvio não duplica nada', async () => {
    const id1 = `wamid_${runId}_1`;
    const id2 = `wamid_${runId}_2`;
    messageIds.push(id1, id2);
    const waId = `55119999${runId.replace(/-/g, '').slice(0, 7)}`;
    const body = makePayload([
      { id: id1, from: waId },
      { id: id2, from: waId },
    ]);

    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, messages: 2, statuses: 0 });

    const contact = await prisma.contact.findUnique({
      where: { tenantId_phone: { tenantId, phone: waId } },
    });
    expect(contact?.name).toBe('Maria Cliente');
    expect(contact?.type).toBe('LEAD');
    if (!contact) throw new Error('contato não criado');

    const conversation = await prisma.conversation.findFirst({
      where: { tenantId, contactId: contact.id },
    });
    expect(conversation?.status).toBe('UNREAD');
    expect(conversation?.lastMessagePreview).toBe('Olá, tudo bem?');

    const inbound = await prisma.message.findMany({
      where: { externalId: { in: [id1, id2] } },
    });
    expect(inbound).toHaveLength(2);
    expect(inbound.every((message) => message.direction === 'INBOUND')).toBe(true);
    expect(inbound.every((message) => message.conversationId === conversation?.id)).toBe(true);

    // Reenvio da Meta: mesmo corpo → 200, zero linhas novas em tudo.
    const replay = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, messages: 0, statuses: 0 });

    expect(await prisma.webhookEvent.count({ where: { externalId: { in: [id1, id2] } } })).toBe(2);
    expect(await prisma.message.count({ where: { externalId: { in: [id1, id2] } } })).toBe(2);
    expect(await prisma.contact.count({ where: { tenantId, phone: waId } })).toBe(1);
    expect(await prisma.conversation.count({ where: { tenantId } })).toBe(1);
  });

  it('conversa AWAITING_HUMAN é REUSADA e o estado é preservado na escrita do INBOUND', async () => {
    const conversation = await prisma.conversation.findFirstOrThrow({
      where: { tenantId },
      include: { contact: { select: { phone: true } } },
    });
    if (!conversation.contact.phone) throw new Error('contato sem phone na fixture');
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { status: 'AWAITING_HUMAN' },
    });

    const id = `wamid_${runId}_awaiting`;
    messageIds.push(id);
    const body = makePayload([{ id, from: conversation.contact.phone, body: 'e então?' }]);

    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, messages: 1, statuses: 0 });

    const inbound = await prisma.message.findUniqueOrThrow({ where: { externalId: id } });
    expect(inbound.direction).toBe('INBOUND');

    // Mesma conversa (não abre uma nova) e estado de negócio preservado:
    // a mensagem chega, mas a IA continua pausada até o humano atender.
    expect(inbound.conversationId).toBe(conversation.id);
    const refreshed = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(refreshed.status).toBe('AWAITING_HUMAN');
    expect(
      await prisma.conversation.count({ where: { tenantId, contactId: conversation.contactId } }),
    ).toBe(1);
  });

  it('conversa HUMAN_ACTIVE é REUSADA e o estado + timestamp dos 60 min são preservados', async () => {
    const conversation = await prisma.conversation.findFirstOrThrow({
      where: { tenantId },
      include: { contact: { select: { phone: true } } },
    });
    if (!conversation.contact.phone) throw new Error('contato sem phone na fixture');
    const humanAt = new Date(Date.now() - 10 * 60 * 1000); // 10 min atrás — dentro da janela
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { status: 'HUMAN_ACTIVE', lastHumanMessageAt: humanAt },
    });

    const id = `wamid_${runId}_humanactive`;
    messageIds.push(id);
    const body = makePayload([{ id, from: conversation.contact.phone, body: 'oi, ainda tá aí?' }]);

    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, messages: 1, statuses: 0 });

    const inbound = await prisma.message.findUniqueOrThrow({ where: { externalId: id } });
    expect(inbound.direction).toBe('INBOUND');

    // Mesma conversa (nunca uma nova — abrir uma nova ACORDARIA a IA) e
    // o estado de negócio preservado: a mensagem chega, o atendimento
    // humano segue e o relógio dos 60 minutos NÃO é reiniciado pelo cliente.
    expect(inbound.conversationId).toBe(conversation.id);
    const refreshed = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(refreshed.status).toBe('HUMAN_ACTIVE');
    expect(refreshed.lastHumanMessageAt?.getTime()).toBe(humanAt.getTime());
    expect(
      await prisma.conversation.count({ where: { tenantId, contactId: conversation.contactId } }),
    ).toBe(1);
  });

  it('payload de outro phoneNumberId → 0 mensagens, nenhuma linha', async () => {
    const waId = `55119998${runId.replace(/-/g, '').slice(0, 7)}`;
    const body = makePayload([{ id: `wamid_${runId}_alheio`, from: waId }], {
      phoneNumberId: '000000000000',
    });
    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, messages: 0, statuses: 0 });
    expect(await prisma.contact.count({ where: { tenantId, phone: waId } })).toBe(0);
    expect(await prisma.message.count({ where: { externalId: `wamid_${runId}_alheio` } })).toBe(0);
  });

  it('conexão ≠ ACTIVE → recebe sem processar nada', async () => {
    await prisma.whatsAppConnection.update({
      where: { id: connectionId },
      data: { status: 'PENDING_VERIFICATION' },
    });
    try {
      const waId = `55119997${runId.replace(/-/g, '').slice(0, 7)}`;
      const body = makePayload([{ id: `wamid_${runId}_pending`, from: waId }]);
      const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
        params: Promise.resolve({ connectionId }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true, messages: 0, statuses: 0 });
      expect(await prisma.contact.count({ where: { tenantId, phone: waId } })).toBe(0);
    } finally {
      await prisma.whatsAppConnection.update({
        where: { id: connectionId },
        data: { status: 'ACTIVE', webhookVerifiedAt: new Date() },
      });
    }
  });

  it('não-texto → linha com placeholder honesto e SEM job de resposta', async () => {
    vi.mocked(enqueueWhatsAppReply).mockClear();
    const id = `wamid_${runId}_image`;
    messageIds.push(id);
    const waId = `55119996${runId.replace(/-/g, '').slice(0, 7)}`;
    const body = makePayload([{ id, from: waId, type: 'image' }]);

    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, messages: 1, statuses: 0 });

    const row = await prisma.message.findUnique({ where: { externalId: id } });
    expect(row?.direction).toBe('INBOUND');
    expect(row?.body).toBe('Mensagem não suportada (tipo: image)');
    expect(enqueueWhatsAppReply).not.toHaveBeenCalled();
  });

  it('texto → enfileira a resposta com o id da linha criada (jobId da fila)', async () => {
    vi.mocked(enqueueWhatsAppReply).mockClear();
    const id = `wamid_${runId}_job`;
    messageIds.push(id);
    const waId = `55119995${runId.replace(/-/g, '').slice(0, 7)}`;
    const body = makePayload([{ id, from: waId, body: 'Quero um orçamento' }]);

    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(200);

    const messageRow = await prisma.message.findUniqueOrThrow({ where: { externalId: id } });
    const conversationRow = await prisma.conversation.findUniqueOrThrow({
      where: { id: messageRow.conversationId },
    });
    expect(enqueueWhatsAppReply).toHaveBeenCalledTimes(1);
    expect(vi.mocked(enqueueWhatsAppReply).mock.calls[0]?.[0]).toEqual({
      connectionId,
      conversationId: conversationRow.id,
      inboundMessageId: messageRow.id,
    });
  });

  it('enqueue=false → fallback síncrono envia via Graph (fetch mockado) e responde 200', async () => {
    vi.mocked(enqueueWhatsAppReply).mockResolvedValue(false);
    const id = `wamid_${runId}_fallback`;
    messageIds.push(id);
    const waId = `55119994${runId.replace(/-/g, '').slice(0, 7)}`;
    const body = makePayload([{ id, from: waId, body: 'Olá, preciso de ajuda' }]);

    // Roteia por URL: Graph responde OK; qualquer outro host (ex.: LLM,
    // se DEEPSEEK_API_KEY estiver setado) falha → fallback degradado.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('graph.facebook.com')) {
          return new Response(JSON.stringify({ messages: [{ id: `wamid_${runId}_out` }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: { message: 'indisponível' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    try {
      const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
        params: Promise.resolve({ connectionId }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true, messages: 1, statuses: 0 });

      const inboundRow = await prisma.message.findUniqueOrThrow({ where: { externalId: id } });
      expect(await waitForOutbound(inboundRow.conversationId)).toBe(true);

      const outbound = await prisma.message.findFirstOrThrow({
        where: { conversationId: inboundRow.conversationId, direction: 'OUTBOUND' },
      });
      expect(outbound.externalId).toBe(`wamid_${runId}_out`);
      const conversation = await prisma.conversation.findUniqueOrThrow({
        where: { id: inboundRow.conversationId },
      });
      // Resposta automática não lê pelo humano: continua UNREAD até abrir
      // no painel (o sino notifica a mensagem nova do cliente).
      expect(conversation.status).toBe('UNREAD');
      expect(conversation.lastMessagePreview).toBe(previewFromBody(outbound.body));
      // Degradado (LLM falhou): resposta enviada mesmo assim, SEM AIUsage.
      expect(await prisma.aIUsage.count({ where: { tenantId } })).toBe(0);
      expect(await prisma.aIAgent.count({ where: { tenantId, active: true } })).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
      vi.mocked(enqueueWhatsAppReply).mockResolvedValue(true);
    }
  });

  it('corpo adulterado → 401', async () => {
    const body = makePayload([{ id: `wamid_${runId}_x` }]);
    const response = await POST(
      postRequest(`${BASE}/${connectionId}`, body, sign(body.replace('_x', '_y'))),
      { params: Promise.resolve({ connectionId }) },
    );
    expect(response.status).toBe(401);
  });

  it('sem header de assinatura → 401', async () => {
    const body = makePayload([{ id: `wamid_${runId}_z` }]);
    const response = await POST(postRequest(`${BASE}/${connectionId}`, body), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(401);
  });

  it('sem WHATSAPP_APP_SECRET → 503 falha-fechada', async () => {
    const original = process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_APP_SECRET;
    try {
      const body = makePayload([{ id: `wamid_${runId}_w` }]);
      const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
        params: Promise.resolve({ connectionId }),
      });
      expect(response.status).toBe(503);
    } finally {
      process.env.WHATSAPP_APP_SECRET = original;
    }
  });

  it('conexão inexistente → 404', async () => {
    const missingId = randomUUID();
    const body = makePayload([{ id: `wamid_${runId}_v` }]);
    const response = await POST(postRequest(`${BASE}/${missingId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId: missingId }),
    });
    expect(response.status).toBe(404);
  });

  it('statuses entregues avançam o OUTBOUND (monotônico); replay e id inexistente → statuses: 0', async () => {
    const conversation = await prisma.conversation.findFirstOrThrow({ where: { tenantId } });
    const externalId = `wamid_${runId}_status_out`;
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'OUTBOUND',
        body: 'Resposta automática',
        externalId,
      },
    });

    const statusPayload = (statuses: Array<{ id: string; status: string; timestamp?: string }>) =>
      JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'entry-1',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: {
                    display_phone_number: '5511999999999',
                    phone_number_id: PHONE_NUMBER_ID,
                  },
                  statuses,
                },
              },
            ],
          },
        ],
      });

    // delivered → status + deliveredAt
    const deliveredBody = statusPayload([
      { id: externalId, status: 'delivered', timestamp: '1700000100' },
    ]);
    const delivered = await POST(
      postRequest(`${BASE}/${connectionId}`, deliveredBody, sign(deliveredBody)),
      { params: Promise.resolve({ connectionId }) },
    );
    expect(delivered.status).toBe(200);
    expect(await delivered.json()).toEqual({ received: true, messages: 0, statuses: 1 });

    const deliveredRow = await prisma.message.findUniqueOrThrow({ where: { externalId } });
    expect(deliveredRow.deliveryStatus).toBe('DELIVERED');
    expect(deliveredRow.deliveredAt?.getTime()).toBe(1700000100 * 1000);

    // read → avança para READ e completa readAt
    const readBody = statusPayload([{ id: externalId, status: 'read', timestamp: '1700000110' }]);
    const read = await POST(postRequest(`${BASE}/${connectionId}`, readBody, sign(readBody)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ received: true, messages: 0, statuses: 1 });

    const readRow = await prisma.message.findUniqueOrThrow({ where: { externalId } });
    expect(readRow.deliveryStatus).toBe('READ');
    expect(readRow.readAt?.getTime()).toBe(1700000110 * 1000);

    // Replay da Meta (mesmo status) → 0 aplicados (monotônico)
    const replay = await POST(postRequest(`${BASE}/${connectionId}`, readBody, sign(readBody)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, messages: 0, statuses: 0 });

    // Id inexistente → 0 aplicados (nunca lança)
    const unknownBody = statusPayload([
      { id: `wamid_${runId}_inexistente`, status: 'delivered', timestamp: '1700000120' },
    ]);
    const unknown = await POST(
      postRequest(`${BASE}/${connectionId}`, unknownBody, sign(unknownBody)),
      { params: Promise.resolve({ connectionId }) },
    );
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual({ received: true, messages: 0, statuses: 0 });
  });

  it('corpo não-JSON → 400', async () => {
    const body = 'não é json';
    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(400);
  });
});
