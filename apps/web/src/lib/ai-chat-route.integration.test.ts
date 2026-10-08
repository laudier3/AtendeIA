/**
 * Rota POST /api/painel/ai/chat (Fase 3): gate de assinatura real (403),
 * validação Zod (400), persistência de conversa/mensagens/AIUsage e
 * rate limit por usuário (429). Provider de IA mockado (sem rede — a
 * rede é coberta pelo teste unit do cliente OpenAI-compatible) e
 * getCurrentUser mockado com fixtures por teste.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

const providerMock = vi.hoisted(() => ({ chatCompletion: vi.fn() }));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'openai',
}));

import { prisma } from '@smartatende/database';
import { GET, POST } from '@/app/api/painel/ai/chat/route';

const runId = randomUUID().slice(0, 8);

let tenantActiveId = '';
let tenantFreeId = '';
let userId = '';

function sessionFixture(tenantId: string, tenantName: string) {
  return {
    id: userId,
    name: 'User Teste',
    email: `chat-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `chat-${runId}`,
      name: tenantName,
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function chatRequest(conversationId?: string) {
  return new Request('http://localhost/api/painel/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(conversationId ? { conversationId } : {}),
      messages: [{ role: 'user', content: 'Quero agendar uma consulta.' }],
    }),
  });
}

const ORIGINAL_AI_MODEL = process.env.AI_MODEL;

beforeAll(async () => {
  // Determinístico: o model testado é o default do provider mockado, não o
  // AI_MODEL do .env da máquina.
  delete process.env.AI_MODEL;
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const [tenantA, tenantB, user] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `chat-a-${runId}`, name: 'Chat Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `chat-b-${runId}`, name: 'Chat Tenant B', planId: starter.id },
    }),
    prisma.user.create({
      data: { email: `chat-${runId}@teste.local`, name: 'User Teste', passwordHash: null },
    }),
  ]);
  tenantActiveId = tenantA.id;
  tenantFreeId = tenantB.id;
  userId = user.id;

  await prisma.subscription.create({
    data: { tenantId: tenantActiveId, planId: starter.id, status: 'ACTIVE' },
  });
});

afterAll(async () => {
  if (ORIGINAL_AI_MODEL !== undefined) process.env.AI_MODEL = ORIGINAL_AI_MODEL;
  else delete process.env.AI_MODEL;
  await prisma.aIUsage.deleteMany({ where: { tenantId: { in: [tenantActiveId, tenantFreeId] } } });
  await prisma.aiChatMessage.deleteMany({
    where: { conversation: { tenantId: { in: [tenantActiveId, tenantFreeId] } } },
  });
  await prisma.aiChatConversation.deleteMany({
    where: { tenantId: { in: [tenantActiveId, tenantFreeId] } },
  });
  await prisma.aIAgent.deleteMany({ where: { tenantId: { in: [tenantActiveId, tenantFreeId] } } });
  await prisma.subscription.deleteMany({
    where: { tenantId: { in: [tenantActiveId, tenantFreeId] } },
  });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantActiveId, tenantFreeId] } } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('POST /api/painel/ai/chat', () => {
  it('sem sessão → 401', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    expect((await POST(chatRequest())).status).toBe(401);
  });

  it('sessão sem assinatura → 403 honesto', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantFreeId, 'Chat Tenant B'));
    const response = await POST(chatRequest());
    expect(response.status).toBe(403);
    expect((await response.json()).error).toContain('planos assinados');
  });

  it('corpo inválido → 400', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId, 'Chat Tenant A'));
    const bad = new Request('http://localhost/api/painel/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'assistant', content: 'só eu' }] }),
    });
    expect((await POST(bad)).status).toBe(400);
  });

  it('assinatura ativa → 200, persiste conversa/mensagens/agente/uso e reusa conversa', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId, 'Chat Tenant A'));
    providerMock.chatCompletion.mockResolvedValue({
      content: 'Claro! Qual dia e horário você prefere?',
      usage: { promptTokens: 25, completionTokens: 9, totalTokens: 34 },
    });

    const first = await POST(chatRequest());
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      content: string;
      conversationId: string;
      degraded: boolean;
    };
    expect(firstBody.content).toContain('Claro!');
    expect(firstBody.degraded).toBe(false);

    const conversation = await prisma.aiChatConversation.findUniqueOrThrow({
      where: { id: firstBody.conversationId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    expect(conversation.tenantId).toBe(tenantActiveId);
    expect(conversation.title).toContain('agendar');
    expect(conversation.messages.map((m) => m.role)).toEqual(['USER', 'ASSISTANT']);

    const usage = await prisma.aIUsage.findFirst({ where: { tenantId: tenantActiveId } });
    expect(usage?.promptTokens).toBe(25);
    expect(usage?.model).toBe('gpt-4o-mini');

    const agent = await prisma.aIAgent.findFirst({ where: { tenantId: tenantActiveId } });
    expect(agent?.name).toContain('Chat Tenant A');

    // 2ª mensagem na MESMA conversa → histórico cresce, conversa é a mesma.
    const followUp = new Request('http://localhost/api/painel/ai/chat', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: firstBody.conversationId,
        messages: [
          { role: 'user', content: 'Quero agendar uma consulta.' },
          { role: 'assistant', content: 'Claro! Qual dia e horário você prefere?' },
          { role: 'user', content: 'Amanhã às 10h.' },
        ],
      }),
    });
    const second = await POST(followUp);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { conversationId: string };
    expect(secondBody.conversationId).toBe(firstBody.conversationId);

    const messageCount = await prisma.aiChatMessage.count({
      where: { conversationId: firstBody.conversationId },
    });
    expect(messageCount).toBe(4);
  });

  it('LLM fora do ar → 200 com fallback honesto (degraded)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId, 'Chat Tenant A'));
    providerMock.chatCompletion.mockRejectedValue(new Error('Servidor da API indisponível (500)'));

    const response = await POST(chatRequest());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { content: string; degraded: boolean };
    expect(body.degraded).toBe(true);
    expect(body.content).toContain('temporariamente');
  });

  it('anti-IDOR: conversationId de OUTRO tenant nunca vaza nem aceita escrita', async () => {
    // Conversa que existe de verdade, mas de OUTRO tenant (B).
    const foreign = await prisma.aiChatConversation.create({
      data: { tenantId: tenantFreeId, userId, title: 'Conversa privada de B' },
    });
    const foreignMessages = await prisma.aiChatMessage.count({
      where: { conversationId: foreign.id },
    });

    // POST como tenant A com o id de B: não lê a conversa alheia — o
    // getOrCreate abre uma NOVA conversa do próprio A (nunca vaza B).
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId, 'Chat Tenant A'));
    providerMock.chatCompletion.mockResolvedValue({
      content: 'Respondendo o dono certo.',
      usage: { promptTokens: 5, completionTokens: 3, totalTokens: 8 },
    });
    const response = await POST(chatRequest(foreign.id));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { conversationId: string };
    expect(body.conversationId).not.toBe(foreign.id);

    // A conversa de B não ganhou nenhuma mensagem nem mudou de dono.
    expect(await prisma.aiChatMessage.count({ where: { conversationId: foreign.id } })).toBe(
      foreignMessages,
    );
    const stillForeign = await prisma.aiChatConversation.findUniqueOrThrow({
      where: { id: foreign.id },
    });
    expect(stillForeign.tenantId).toBe(tenantFreeId);

    // GET com o id de B como tenant A → 404 (listChatMessages escopado).
    const get = await GET(
      new Request(`http://localhost/api/painel/ai/chat?conversationId=${foreign.id}`),
    );
    expect(get.status).toBe(404);
  });

  it('rate limit por usuário → 429 após o limite da janela', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId, 'Chat Tenant A'));
    providerMock.chatCompletion.mockResolvedValue({
      content: 'ok',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    });

    let status = 200;
    // Limite é 60/janela; as chamadas anteriores deste arquivo já contam.
    for (let i = 0; i < 70 && status !== 429; i++) {
      status = (await POST(chatRequest())).status;
    }
    expect(status).toBe(429);
  }, 30000);
});
