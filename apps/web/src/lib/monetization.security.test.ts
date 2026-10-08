/**
 * Segurança e isolamento da camada de monetização (Fase 3): assinatura,
 * conexão WhatsApp e chat de IA. Prova que dados do Tenant B jamais
 * vazam para consultas do Tenant A (spec: nunca confiar no frontend),
 * que o gate de assinatura é real no backend (sem assinatura → nada
 * persiste), que o limite de números do plano é revalidado na criação
 * e que o access token só existe encriptado em disco.
 *
 * Banco REAL (projeto `security` do Vitest, globalSetup exige Postgres).
 * Mocks mínimos: `server-only` (não-React), `next/navigation` e o
 * provider de IA (sem rede — a rede é coberta pelo teste unit do
 * cliente OpenAI-compatible).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

const providerMock = vi.hoisted(() => ({
  chatCompletion: vi.fn(),
}));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'openai',
}));

import { prisma } from '@smartatende/database';
import { decryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import {
  appendChatMessages,
  getOrCreateChatConversation,
  listChatConversations,
  listChatMessages,
  logAiUsage,
} from '@/lib/ai/chat';
import { runAgentTurn } from '@/lib/ai/agent-core';
import {
  NoActiveSubscriptionError,
  getBillingOverview,
  getSubscriptionForTenant,
  hasActiveSubscription,
} from '@/lib/subscription';
import {
  WhatsAppLimitReachedError,
  countWhatsAppConnections,
  createWhatsAppConnection,
  deleteWhatsAppConnection,
  getWhatsAppConnection,
  getWhatsAppConnections,
  markWebhookVerified,
  recordWebhookEvent,
} from '@/lib/whatsapp/connection';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';

let tenantAId = '';
let tenantBId = '';
let userAId = '';
let userBId = '';
let connectionAId = '';
/** Verify token GERADO no create (Fase 7) — reusado pelo teste do webhook. */
let connectionAVerifyToken = '';
let conversationAId = '';

const ORIGINAL_AI_MODEL = process.env.AI_MODEL;

beforeAll(async () => {
  // Determinístico: o model testado é o default do provider mockado, não o
  // AI_MODEL do .env da máquina.
  delete process.env.AI_MODEL;
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar tokens do WhatsApp.');
  }
  const starter = await prisma.plan.findUnique({ where: { code: 'STARTER' } });
  if (!starter) throw new Error('Seed ausente — rode `npm run db:seed` antes dos testes.');

  const [tenantA, tenantB] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `monet-a-${runId}`, name: 'Monet Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `monet-b-${runId}`, name: 'Monet Tenant B', planId: starter.id },
    }),
  ]);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;

  const [userA, userB] = await Promise.all([
    prisma.user.create({
      data: { email: `monet-a-${runId}@teste.local`, name: 'User A', passwordHash: null },
    }),
    prisma.user.create({
      data: { email: `monet-b-${runId}@teste.local`, name: 'User B', passwordHash: null },
    }),
  ]);
  userAId = userA.id;
  userBId = userB.id;

  // Apenas o Tenant A tem assinatura ACTIVE — B nasce sem (modal no login).
  await prisma.subscription.create({
    data: {
      tenantId: tenantAId,
      planId: starter.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    },
  });
});

afterAll(async () => {
  if (ORIGINAL_AI_MODEL !== undefined) process.env.AI_MODEL = ORIGINAL_AI_MODEL;
  else delete process.env.AI_MODEL;
  await prisma.aIUsage.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
  await prisma.aiChatMessage.deleteMany({
    where: { conversationId: { in: [conversationAId].filter(Boolean) } },
  });
  await prisma.aiChatConversation.deleteMany({
    where: { tenantId: { in: [tenantAId, tenantBId] } },
  });
  await prisma.whatsAppConnection.deleteMany({
    where: { tenantId: { in: [tenantAId, tenantBId] } },
  });
  await prisma.subscription.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  await prisma.$disconnect();
});

describe('assinatura: gate e isolamento', () => {
  it('hasActiveSubscription reflete o status real por tenant', async () => {
    expect(await hasActiveSubscription(tenantAId)).toBe(true);
    expect(await hasActiveSubscription(tenantBId)).toBe(false);
  });

  it('assinatura de A nunca vaza para B', async () => {
    const subscriptionA = await getSubscriptionForTenant(tenantAId);
    expect(subscriptionA?.status).toBe('ACTIVE');
    expect(subscriptionA?.plan.code).toBe('STARTER');
    expect(await getSubscriptionForTenant(tenantBId)).toBeNull();
  });

  it('getBillingOverview: A tem assinatura, B tem plano exibido sem assinatura', async () => {
    const overviewA = await getBillingOverview(tenantAId);
    expect(overviewA?.hasActiveSubscription).toBe(true);
    expect(overviewA?.subscription?.status).toBe('ACTIVE');
    expect(overviewA?.plans.length).toBeGreaterThanOrEqual(3);

    const overviewB = await getBillingOverview(tenantBId);
    expect(overviewB?.hasActiveSubscription).toBe(false);
    expect(overviewB?.subscription).toBeNull();
    expect(overviewB?.currentPlan.code).toBe('STARTER'); // exibido, não assinado
  });

  it('PAST_DUE (dunning) mantém o acesso', async () => {
    await prisma.subscription.update({
      where: { tenantId: tenantAId },
      data: { status: 'PAST_DUE' },
    });
    expect(await hasActiveSubscription(tenantAId)).toBe(true);
    await prisma.subscription.update({
      where: { tenantId: tenantAId },
      data: { status: 'ACTIVE' },
    });
  });
});

describe('conexão WhatsApp: gate real, limite e isolamento', () => {
  // Fase 7: verifyToken saiu do input — é GERADO no servidor e devolvido.
  const input = {
    phoneNumberId: `55${runId.slice(0, 6)}0001`,
    businessAccountId: `12${runId.slice(0, 6)}0001`,
    accessToken: `EAAG-token-super-secreto-${runId}`,
  };

  it('sem assinatura → bloqueado e NADA persiste', async () => {
    await expect(createWhatsAppConnection({ tenantId: tenantBId, ...input })).rejects.toThrow(
      NoActiveSubscriptionError,
    );
    expect(await countWhatsAppConnections(tenantBId)).toBe(0);
  });

  it('com assinatura → cria; secrets só existem ENCRIPTADOS em disco', async () => {
    const connection = await createWhatsAppConnection({ tenantId: tenantAId, ...input });
    connectionAId = connection.id;
    // Verify token forte, gerado internamente (base64url de 24 bytes).
    expect(connection.verifyToken).toMatch(/^[A-Za-z0-9_-]{30,40}$/);
    connectionAVerifyToken = connection.verifyToken;
    expect(connection.status).toBe('PENDING_VERIFICATION');

    // Nunca secrets na view (nem access token encriptado, nem o hash).
    expect(connection).not.toHaveProperty('accessTokenEncrypted');
    expect(connection).not.toHaveProperty('verifyTokenHash');

    const row = await prisma.whatsAppConnection.findUniqueOrThrow({
      where: { id: connectionAId },
    });
    expect(row.accessTokenEncrypted).not.toContain(input.accessToken);
    expect(row.accessTokenEncrypted.startsWith('v1.')).toBe(true);
    expect(decryptSecret(row.accessTokenEncrypted, AUTH_SECRET)).toBe(input.accessToken);
    // Verify token: hash (verificação do webhook) + encriptado (exibição).
    expect(row.verifyTokenHash).toBe(hashVerifyToken(connection.verifyToken));
    expect(row.verifyTokenHash).not.toContain(connection.verifyToken);
    expect(decryptSecret(row.verifyTokenEncrypted ?? '', AUTH_SECRET)).toBe(connection.verifyToken);
  });

  it('limite whatsappNumbers do plano (STARTER=1) bloqueia a 2ª conexão', async () => {
    await expect(
      createWhatsAppConnection({
        tenantId: tenantAId,
        ...input,
        phoneNumberId: `55${runId.slice(0, 6)}0002`,
      }),
    ).rejects.toThrow(WhatsAppLimitReachedError);
    expect(await countWhatsAppConnections(tenantAId)).toBe(1);
  });

  it('IDOR: B não vê nem exclui a conexão de A', async () => {
    expect(await getWhatsAppConnection(tenantBId, connectionAId)).toBeNull();
    expect(await deleteWhatsAppConnection(tenantBId, connectionAId)).toBe(0);
    expect(await getWhatsAppConnection(tenantAId, connectionAId)).not.toBeNull();

    const listB = await getWhatsAppConnections(tenantBId);
    expect(listB).toEqual([]);
    const listA = await getWhatsAppConnections(tenantAId);
    expect(listA.map((c) => c.id)).toEqual([connectionAId]);
  });

  it('webhook: verify token errado → false; certo → ACTIVE com data', async () => {
    expect(await markWebhookVerified(connectionAId, 'token-errado')).toBe(false);
    let connection = await getWhatsAppConnection(tenantAId, connectionAId);
    expect(connection?.status).toBe('PENDING_VERIFICATION');

    expect(await markWebhookVerified(connectionAId, connectionAVerifyToken)).toBe(true);
    connection = await getWhatsAppConnection(tenantAId, connectionAId);
    expect(connection?.status).toBe('ACTIVE');
    expect(connection?.webhookVerifiedAt).not.toBeNull();
  });

  it('exclusão do dono funciona (deleteMany escopado)', async () => {
    expect(await deleteWhatsAppConnection(tenantAId, connectionAId)).toBe(1);
    expect(await countWhatsAppConnections(tenantAId)).toBe(0);
  });
});

describe('webhook: idempotência', () => {
  it('mesmo evento 2× → 1 linha, primeiro true e replay false', async () => {
    const externalId = `wamid-${runId}`;
    expect(await recordWebhookEvent('WHATSAPP', externalId)).toBe(true);
    expect(await recordWebhookEvent('WHATSAPP', externalId)).toBe(false);

    const count = await prisma.webhookEvent.count({
      where: { source: 'WHATSAPP', externalId },
    });
    expect(count).toBe(1);
    await prisma.webhookEvent.deleteMany({ where: { source: 'WHATSAPP', externalId } });
  });
});

describe('chat de IA: isolamento por tenant+usuário', () => {
  it('conversa de A não aparece nem aceita escrita de B', async () => {
    const conversationA = await getOrCreateChatConversation(
      tenantAId,
      userAId,
      null,
      'Primeira conversa de A',
    );
    conversationAId = conversationA.id;

    // B não lista a conversa de A.
    expect(await listChatConversations(tenantBId, userBId)).toEqual([]);

    // ID de A usado por B → null na leitura e FALSE na escrita (nada grava).
    expect(await listChatMessages(tenantBId, userBId, conversationAId)).toBeNull();
    expect(
      await appendChatMessages(tenantBId, userBId, conversationAId, 'intrusão', 'resposta'),
    ).toBe(false);

    // A escreve de verdade e lê as próprias mensagens.
    expect(
      await appendChatMessages(
        tenantAId,
        userAId,
        conversationAId,
        'olá',
        'Olá! Como posso ajudar?',
      ),
    ).toBe(true);
    const messages = await listChatMessages(tenantAId, userAId, conversationAId);
    expect(messages?.map((m) => m.role)).toEqual(['USER', 'ASSISTANT']);

    // B continua sem enxergar nada, mesmo depois da escrita de A.
    expect(await listChatMessages(tenantBId, userBId, conversationAId)).toBeNull();
  });

  it('getOrCreate: ID estrangeiro → conversa nova (nunca vaza a de A)', async () => {
    const other = await getOrCreateChatConversation(tenantBId, userBId, conversationAId, 'minha');
    expect(other.id).not.toBe(conversationAId);
    expect(await listChatMessages(tenantBId, userBId, other.id)).toEqual([]);
    await prisma.aiChatConversation.deleteMany({ where: { id: other.id } });
  });

  it('logAiUsage grava consumo por tenant', async () => {
    await logAiUsage({
      tenantId: tenantAId,
      userId: userAId,
      conversationId: conversationAId,
      model: 'gpt-4o-mini',
      promptTokens: 42,
      completionTokens: 7,
    });
    const usage = await prisma.aIUsage.findFirst({ where: { tenantId: tenantAId } });
    expect(usage?.promptTokens).toBe(42);
    expect(usage?.completionTokens).toBe(7);
  });
});

describe('runAgentTurn: provider mockado', () => {
  const agent = {
    name: 'Lia',
    personality: 'atenciosa',
    tone: 'profissional',
    language: 'pt-BR',
    objective: 'Agendar consultas.',
    useEmojis: true,
    responseLength: 'medio' as const,
    model: null,
    temperature: null,
  };

  it('LLM ok → conteúdo + usage, sem degradação', async () => {
    providerMock.chatCompletion.mockResolvedValue({
      content: 'Posso te ajudar com o agendamento!',
      usage: { promptTokens: 30, completionTokens: 10, totalTokens: 40 },
    });
    const result = await runAgentTurn({
      agent,
      tenantName: 'Clínica A',
      history: [{ role: 'user', content: 'quero agendar' }],
    });
    expect(result.degraded).toBe(false);
    expect(result.content).toBe('Posso te ajudar com o agendamento!');
    expect(result.usage?.totalTokens).toBe(40);
    expect(result.model).toBe('gpt-4o-mini'); // default do provider
  });

  it('LLM fora → fallback rule-based honesto (degraded)', async () => {
    providerMock.chatCompletion.mockRejectedValue(new Error('Servidor da API indisponível (500)'));
    const result = await runAgentTurn({
      agent,
      tenantName: 'Clínica A',
      history: [{ role: 'user', content: 'oi' }],
    });
    expect(result.degraded).toBe(true);
    expect(result.usage).toBeNull();
    expect(result.content).toContain('temporariamente');
    expect(result.errorMessage).toContain('indisponível');
  });
});
