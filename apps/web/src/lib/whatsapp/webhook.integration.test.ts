/**
 * Handler do webhook da WhatsApp Cloud API (Fase 4): GET de verificação
 * (hub.challenge) e POST de eventos com assinatura HMAC construída
 * localmente (como a Meta faz), banco REAL e sem rede. Falha-fechada,
 * idempotência de reenvio e 404/401/403/503 exercitados com Request
 * reais.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * Mocks: apenas `server-only` (não-React).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { prisma } from '@atendeia/database';
import { GET, POST } from '@/app/api/webhooks/whatsapp/[connectionId]/route';
import { encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';

const runId = randomUUID().slice(0, 8);
const VERIFY_TOKEN = `verify-${runId}`;
const APP_SECRET = process.env.WHATSAPP_APP_SECRET ?? '';
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';

let tenantId = '';
let connectionId = '';
const messageIds: string[] = [];

function makePayload(messages: Array<{ id: string }>) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'entry-1', changes: [{ value: { messages } }] }],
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
      phoneNumberId: `55${runId.slice(0, 6)}9999`,
      businessAccountId: `12${runId.slice(0, 6)}9999`,
      accessTokenEncrypted: encryptSecret(`EAAG-${runId}`, AUTH_SECRET),
      verifyTokenHash: hashVerifyToken(VERIFY_TOKEN),
    },
  });
  connectionId = connection.id;
});

afterAll(async () => {
  await prisma.webhookEvent.deleteMany({ where: { externalId: { in: messageIds } } });
  await prisma.whatsAppConnection.deleteMany({ where: { tenantId } });
  await prisma.subscription.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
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
  it('assinatura válida → 200 e eventos registrados; reenvio não duplica', async () => {
    const id1 = `wamid_${runId}_1`;
    const id2 = `wamid_${runId}_2`;
    messageIds.push(id1, id2);
    const body = makePayload([{ id: id1 }, { id: id2 }]);

    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, messages: 2 });

    // Reenvio da Meta: mesmo corpo → 200 de novo, 1 linha por mensagem só.
    const replay = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(replay.status).toBe(200);
    const count = await prisma.webhookEvent.count({
      where: { externalId: { in: [id1, id2] } },
    });
    expect(count).toBe(2);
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

  it('evento sem mensagens (status) → 200 com 0 mensagens', async () => {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: 'entry-1', changes: [{ value: { statuses: [{ id: 'status-1' }] } }] }],
    });
    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, messages: 0 });
  });

  it('corpo não-JSON → 400', async () => {
    const body = 'não é json';
    const response = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(400);
  });
});
