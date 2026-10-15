/**
 * Segurança da integração Evolution (projeto `security`): banco REAL,
 * fetch TRIPWIRE (qualquer caminho que tente rede real falha alto).
 * Propriedades sob teste: webhook sem credencial/credencial forjada não
 * cria NADA; segredo de uma instância na URL de outra → 404 (credencial
 * ≠ instância); replay não duplica; mensagem de A só cria dados no
 * tenant A (B intocado — isolamento entre tenants); respostas HTTP NUNCA
 * carregam secrets (apikey global, token da instância, hash do segredo,
 * QR cru fora do contrato do painel); endpoint de polling do painel 401
 * sem sessão e 429 no limite por tenant; IDs inválidos não derrubam nada.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const queueMock = vi.hoisted(() => ({ enqueueWhatsAppReply: vi.fn() }));
vi.mock('@/lib/whatsapp/reply-queue', () => queueMock);

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { prisma } from '@smartatende/database';
import { GET as GET_EVOLUTION_STATUS } from '@/app/api/painel/evolution/route';
import { POST } from '@/app/api/webhooks/evolution/[instanceName]/route';
import { encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const EVOLUTION_API_KEY = process.env.EVOLUTION_API_KEY ?? '';

const SECRET_A = `secret-a-${runId}`;
const SECRET_B = `secret-b-${runId}`;
const NAME_A = `st-sec-a-${runId}`;
const NAME_B = `st-sec-b-${runId}`;

// Telefones SÓ com dígitos (runId é hex — o parser exige JID numérico).
const digits = [...runId.replace(/-/g, '')].map((char) => String(char.charCodeAt(0) % 10)).join('');
const WA_A = `55119${digits.slice(0, 7)}`;
const WA_B = `55119${digits.slice(0, 7)}0`;

const tenantIds: string[] = [];
const tenantSlugs: Record<string, string> = {};
let tenantAId = '';
let tenantBId = '';
let instanceAId = '';
let instanceBId = '';

function sessionFixture(tenantId: string, slug: string) {
  return {
    id: `user-sec-${runId}`,
    name: 'User Security',
    email: `evo-sec-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug,
      name: 'Evolution Security Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function post(instanceName: string, body: string, secret: string | null): Request {
  return new Request(`http://localhost/api/webhooks/evolution/${instanceName}`, {
    method: 'POST',
    headers: secret === null ? {} : { 'x-smartatende-webhook-secret': secret },
    body,
  });
}

function deliver(instanceName: string, payload: unknown, secret: string | null): Promise<Response> {
  return POST(post(instanceName, JSON.stringify(payload), secret), {
    params: Promise.resolve({ instanceName }),
  });
}

function messagePayload(remoteJid: string, messageId: string) {
  return {
    event: 'MESSAGES_UPSERT',
    instance: NAME_A,
    message: {
      key: { remoteJid, fromMe: false, id: messageId },
      message: { conversation: 'Olá' },
      pushName: 'Cliente',
      messageTimestamp: 1700000000,
    },
  };
}

async function seedTenant(slug: string): Promise<string> {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug, name: 'Evolution Security Tenant', planId: starter.id },
  });
  tenantIds.push(tenant.id);
  tenantSlugs[tenant.id] = slug;
  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: starter.id, status: 'ACTIVE' },
  });
  return tenant.id;
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar o QR no teste.');
  }
  // Tripwire: NENHUM caminho destes testes pode chamar rede real.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('fetch real chamado no teste de segurança'))),
  );
  queueMock.enqueueWhatsAppReply.mockResolvedValue(true);

  tenantAId = await seedTenant(`evo-sec-a-${runId}`);
  tenantBId = await seedTenant(`evo-sec-b-${runId}`);

  const instanceA = await prisma.evolutionInstance.create({
    data: {
      tenantId: tenantAId,
      instanceName: NAME_A,
      webhookSecretHash: hashVerifyToken(SECRET_A),
      state: 'CONNECTED',
      phone: WA_A,
    },
  });
  instanceAId = instanceA.id;
  const instanceB = await prisma.evolutionInstance.create({
    data: {
      tenantId: tenantBId,
      instanceName: NAME_B,
      webhookSecretHash: hashVerifyToken(SECRET_B),
      state: 'CONNECTED',
      phone: WA_B,
    },
  });
  instanceBId = instanceB.id;
});

beforeEach(() => {
  queueMock.enqueueWhatsAppReply.mockClear();
});

afterAll(async () => {
  closeRealtimePublisher();
  await prisma.webhookEvent.deleteMany({
    where: { source: 'EVOLUTION', externalId: { startsWith: `${instanceAId}:` } },
  });
  await prisma.webhookEvent.deleteMany({
    where: { source: 'EVOLUTION', externalId: { startsWith: `${instanceBId}:` } },
  });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

async function countsOf(tenantId: string, instanceId: string) {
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

describe('webhook da Evolution (segurança)', () => {
  it('sem segredo, segredo forjado e JSON inválido → 401/401/400 com ZERO linhas e ZERO jobs', async () => {
    const noSecret = await deliver(
      NAME_A,
      messagePayload(`${WA_A}@s.whatsapp.net`, `sec1_${runId}`),
      null,
    );
    expect(noSecret.status).toBe(401);

    const forged = await deliver(
      NAME_A,
      messagePayload(`${WA_A}@s.whatsapp.net`, `sec1_${runId}`),
      `forjado-${runId}`,
    );
    expect(forged.status).toBe(401);

    const badJson = await POST(post(NAME_A, 'não é json', SECRET_A), {
      params: Promise.resolve({ instanceName: NAME_A }),
    });
    expect(badJson.status).toBe(400);

    expect(await countsOf(tenantAId, instanceAId)).toEqual({
      contacts: 0,
      conversations: 0,
      messages: 0,
      events: 0,
    });
    expect(queueMock.enqueueWhatsAppReply).not.toHaveBeenCalled();
  });

  it('segredo de B na URL de A → 404 (a credencial autentica UMA instância)', async () => {
    const response = await deliver(
      NAME_A,
      messagePayload(`${WA_A}@s.whatsapp.net`, `sec2_${runId}`),
      SECRET_B,
    );
    expect(response.status).toBe(404);
    expect(await countsOf(tenantAId, instanceAId)).toEqual({
      contacts: 0,
      conversations: 0,
      messages: 0,
      events: 0,
    });
  });

  it('replay do MESMO id → 1 contato/conversa/mensagem/evento, 1 job (sem duplicar)', async () => {
    const id = `sec3_${runId}`;
    const payload = messagePayload(`${WA_A}@s.whatsapp.net`, id);

    const first = await deliver(NAME_A, payload, SECRET_A);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true, messages: 1 });

    const replay = await deliver(NAME_A, payload, SECRET_A);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, messages: 0 });

    expect(await countsOf(tenantAId, instanceAId)).toEqual({
      contacts: 1,
      conversations: 1,
      messages: 1,
      events: 1,
    });
    expect(queueMock.enqueueWhatsAppReply).toHaveBeenCalledTimes(1);
  });

  it('ISOLAMENTO entre tenants: mensagem da instância A cria dados SÓ no tenant A', async () => {
    const beforeB = await countsOf(tenantBId, instanceBId);

    const response = await deliver(
      NAME_A,
      messagePayload(`${WA_A}@s.whatsapp.net`, `sec4_${runId}`),
      SECRET_A,
    );
    expect(response.status).toBe(200);

    const afterA = await countsOf(tenantAId, instanceAId);
    expect(afterA.contacts).toBe(1);
    expect(afterA.conversations).toBe(1);

    // O tenant B (outra instância, outro segredo) fica INTOCADO.
    expect(await countsOf(tenantBId, instanceBId)).toEqual(beforeB);

    // E a conversa criada pertence ao tenant A (nunca "vaza" para B).
    const conversation = await prisma.conversation.findFirstOrThrow({
      where: { tenantId: tenantAId },
    });
    expect(conversation.tenantId).toBe(tenantAId);
    expect(conversation.tenantId).not.toBe(tenantBId);
  });

  it('payload de grupo/fromMe/malformado → 200 sem linhas novas e sem 500', async () => {
    const before = await countsOf(tenantAId, instanceAId);

    const cases: Array<{ label: string; payload: unknown }> = [
      {
        label: 'grupo',
        payload: messagePayload('120363000000000000@g.us', `sec5a_${runId}`),
      },
      {
        label: 'fromMe',
        payload: {
          event: 'MESSAGES_UPSERT',
          instance: NAME_A,
          message: {
            key: { remoteJid: `${WA_A}@s.whatsapp.net`, fromMe: false, id: `sec5b_${runId}` },
            fromMe: true,
            message: { conversation: 'eco nosso' },
          },
        },
      },
      { label: 'array', payload: [{ event: 'MESSAGES_UPSERT' }] },
      { label: 'nulo', payload: null },
    ];

    for (const testCase of cases) {
      const response = await deliver(NAME_A, testCase.payload, SECRET_A);
      expect(response.status, testCase.label).toBe(200);
    }

    expect(await countsOf(tenantAId, instanceAId)).toEqual(before);
    expect(queueMock.enqueueWhatsAppReply).not.toHaveBeenCalled();
  });

  it('respostas HTTP NUNCA carregam secrets (apikey global, segredo, token, QR cru fora do contrato)', async () => {
    const bodies: string[] = [];
    for (const response of [
      await deliver(NAME_A, messagePayload(`${WA_A}@s.whatsapp.net`, `sec6_${runId}`), SECRET_A),
      await deliver(
        NAME_A,
        { event: 'CONNECTION_UPDATE', instance: NAME_A, state: 'open' },
        SECRET_A,
      ),
      await POST(post(NAME_A, 'x', SECRET_A), {
        params: Promise.resolve({ instanceName: NAME_A }),
      }),
      await POST(post(NAME_A, JSON.stringify({ event: 'X' }), SECRET_A), {
        params: Promise.resolve({ instanceName: NAME_A }),
      }),
    ]) {
      bodies.push(JSON.stringify(await response.json()));
    }

    for (const body of bodies) {
      expect(body).not.toContain(SECRET_A);
      expect(body).not.toContain(SECRET_B);
      expect(body).not.toContain('v1.');
      expect(body).not.toContain('tokenEncrypted');
      expect(body).not.toContain('webhookSecretHash');
      if (EVOLUTION_API_KEY) expect(body).not.toContain(EVOLUTION_API_KEY);
    }
  });
});

describe('endpoint de status do painel (segurança)', () => {
  it('sem sessão → 401', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    const response = await GET_EVOLUTION_STATUS();
    expect(response.status).toBe(401);
  });

  it('sessão de A vê a instância de A (com QR do contrato) e NUNCA secrets', async () => {
    // Instância de A com QR gravado (aguardando scan) — o contrato do
    // painel permite o QR (credencial de pareamento) e o NÚMERO validado;
    // token/hash/remoteJid cru não existem na view por construção.
    await prisma.evolutionInstance.update({
      where: { id: instanceAId },
      data: {
        state: 'CONNECTING',
        qrEncrypted: encryptSecret('QR_DO_PAINEL', AUTH_SECRET),
        qrGeneratedAt: new Date(),
        qrCount: 2,
      },
    });

    authMock.getCurrentUser.mockResolvedValue(
      sessionFixture(tenantAId, tenantSlugs[tenantAId] as string),
    );
    const response = await GET_EVOLUTION_STATUS();
    expect(response.status).toBe(200);

    const body = JSON.stringify(await response.json());
    expect(body).toContain('QR_DO_PAINEL'); // o QR em si é o contrato do painel
    expect(body).not.toContain(SECRET_A);
    expect(body).not.toContain('v1.'); // nunca o token/segredo encriptado bruto
    expect(body).not.toContain('tokenEncrypted');
    expect(body).not.toContain('webhookSecretHash');
    expect(body).not.toContain('remoteJid');
    if (EVOLUTION_API_KEY) expect(body).not.toContain(EVOLUTION_API_KEY);

    await prisma.evolutionInstance.update({
      where: { id: instanceAId },
      data: { state: 'CONNECTED', phone: WA_A, qrEncrypted: null, qrGeneratedAt: null },
    });
  });

  it('rate limit por tenant → 429 na 41ª chamada (polling não vira vetor de abuso)', async () => {
    const slug = `evo-sec-rl-${runId}`;
    const tenantId = await seedTenant(slug);
    await prisma.evolutionInstance.create({
      data: {
        tenantId,
        instanceName: `st-sec-rl-${runId}`,
        webhookSecretHash: hashVerifyToken(`secret-rl-${runId}`),
        state: 'CONNECTED',
        phone: WA_B,
      },
    });

    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId, slug));

    let lastStatus = 0;
    for (let i = 0; i < 41; i += 1) {
      const response = await GET_EVOLUTION_STATUS();
      lastStatus = response.status;
    }
    expect(lastStatus).toBe(429);

    // E o corpo do 429 também não vaza nada.
    const response = await GET_EVOLUTION_STATUS();
    expect(response.status).toBe(429);
    const body = JSON.stringify(await response.json());
    if (EVOLUTION_API_KEY) expect(body).not.toContain(EVOLUTION_API_KEY);
  });
});
