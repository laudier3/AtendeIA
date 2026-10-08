/**
 * Rota POST /api/suporte/chat (chat de suporte do SaaS): SEM gate de
 * assinatura — suporte é para TODOS (200 até para usuário de tenant sem
 * assinatura E para visitantes sem sessão da home, com rate limit por IP
 * e nada de AIUsage para anônimo), validação Zod (400), system prompt
 * montado SÓ com a FAQ ativa do banco (a inativa nunca viaja), custo
 * contabilizado em AIUsage para logados (conversationId null — nada de
 * conversa é persistido) e rate limit por usuário (429). Provider de IA
 * mockado (sem rede) e getCurrentUser/getClientIp mockados por teste.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn(), getClientIp: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

const providerMock = vi.hoisted(() => ({ chatCompletion: vi.fn() }));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'openai',
}));

import { prisma } from '@smartatende/database';
import { POST } from '@/app/api/suporte/chat/route';

const runId = randomUUID().slice(0, 8);

let tenantActiveId = '';
let tenantNoSubId = '';
let userId = '';
let rateLimitUserId = '';

function sessionFixture(tenantId: string, sessionUserId = userId) {
  return {
    id: sessionUserId,
    name: 'User Suporte',
    email: `suporte-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `suporte-${runId}`,
      name: 'Tenant Suporte',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function supportRequest(messages: Array<{ role: 'user' | 'assistant'; content: string }>) {
  return new Request('http://localhost/api/suporte/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
}

const ACTIVE_QUESTION = `faq-ativa-${runId}`;
const INACTIVE_QUESTION = `faq-inativa-${runId}`;

/** System prompt do payload que o provider recebeu na ÚLTIMA chamada. */
function lastSystemPrompt(): string {
  const call = providerMock.chatCompletion.mock.calls.at(-1);
  if (!call) throw new Error('provider não foi chamado');
  const { messages } = call[0] as { messages: Array<{ role: string; content: string }> };
  return messages.find((m) => m.role === 'system')?.content ?? '';
}

const ORIGINAL_AI_MODEL = process.env.AI_MODEL;

beforeAll(async () => {
  // Determinístico: o model testado é o default do provider mockado, não o
  // AI_MODEL do .env da máquina.
  delete process.env.AI_MODEL;
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const [tenantA, tenantB, user, rlUser] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `sup-a-${runId}`, name: 'Suporte A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `sup-b-${runId}`, name: 'Suporte B', planId: starter.id },
    }),
    prisma.user.create({
      data: { email: `suporte-${runId}@teste.local`, name: 'User Suporte', passwordHash: null },
    }),
    prisma.user.create({
      data: {
        email: `suporte-rl-${runId}@teste.local`,
        name: 'User Rate Limit',
        passwordHash: null,
      },
    }),
  ]);
  tenantActiveId = tenantA.id;
  tenantNoSubId = tenantB.id;
  userId = user.id;
  rateLimitUserId = rlUser.id;

  // Tenant A: assinatura ativa. Tenant B: NENHUMA assinatura — o suporte
  // não exige plano (contraste com o chat de IA do painel, que exige 403).
  await prisma.subscription.create({
    data: { tenantId: tenantActiveId, planId: starter.id, status: 'ACTIVE' },
  });

  await prisma.supportFaqItem.createMany({
    data: [
      { question: ACTIVE_QUESTION, answer: 'Resposta oficial de suporte.', sortOrder: 0 },
      { question: INACTIVE_QUESTION, answer: 'Não deve aparecer.', sortOrder: 1, active: false },
    ],
  });
});

afterAll(async () => {
  if (ORIGINAL_AI_MODEL !== undefined) process.env.AI_MODEL = ORIGINAL_AI_MODEL;
  else delete process.env.AI_MODEL;
  await prisma.aIUsage.deleteMany({ where: { tenantId: { in: [tenantActiveId, tenantNoSubId] } } });
  await prisma.supportFaqItem.deleteMany({
    where: { question: { in: [ACTIVE_QUESTION, INACTIVE_QUESTION] } },
  });
  await prisma.subscription.deleteMany({
    where: { tenantId: { in: [tenantActiveId, tenantNoSubId] } },
  });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantActiveId, tenantNoSubId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, rateLimitUserId] } } });
  await prisma.$disconnect();
});

describe('POST /api/suporte/chat', () => {
  it('visitante sem sessão → 200 (IA da home responde também) e NADA vai para o AIUsage', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    authMock.getClientIp.mockResolvedValue('203.0.113.10');
    providerMock.chatCompletion.mockResolvedValue({
      content: 'Resposta para o visitante da home.',
      usage: { promptTokens: 8, completionTokens: 4, totalTokens: 12 },
    });

    const usageBefore = await prisma.aIUsage.count({ where: { tenantId: tenantActiveId } });
    const response = await POST(
      supportRequest([{ role: 'user', content: 'Como funciona o teste grátis?' }]),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { content: string; degraded: boolean };
    expect(body.content).toContain('Resposta para o visitante da home.');
    expect(body.degraded).toBe(false);

    const system = lastSystemPrompt();
    expect(system).toContain('Responda SOMENTE com base na FAQ oficial');
    expect(system).toContain(ACTIVE_QUESTION);

    // Anônimo não tem tenant para atribuir: o uso fica FORA do AIUsage
    // (o custo é limitado pelo rate limit por IP).
    expect(await prisma.aIUsage.count({ where: { tenantId: tenantActiveId } })).toBe(usageBefore);
  });

  it('visitante: corpo inválido → 400', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    authMock.getClientIp.mockResolvedValue('203.0.113.11');
    const onlyAssistant = supportRequest([{ role: 'assistant', content: 'só eu' }]);
    expect((await POST(onlyAssistant)).status).toBe(400);
  });

  it('corpo inválido → 400 (última mensagem não é do usuário; JSON inválido)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId));

    const onlyAssistant = supportRequest([{ role: 'assistant', content: 'só eu' }]);
    expect((await POST(onlyAssistant)).status).toBe(400);

    const notJson = new Request('http://localhost/api/suporte/chat', {
      method: 'POST',
      body: 'isso não é json',
    });
    expect((await POST(notJson)).status).toBe(400);
  });

  it('200: system prompt com regras + FAQ ativa do banco e AIUsage logado (conversationId null)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId));
    providerMock.chatCompletion.mockResolvedValue({
      content: 'Resposta baseada na FAQ oficial.',
      usage: { promptTokens: 12, completionTokens: 5, totalTokens: 17 },
    });

    const response = await POST(supportRequest([{ role: 'user', content: ACTIVE_QUESTION }]));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { content: string; degraded: boolean };
    expect(body.content).toContain('Resposta baseada na FAQ oficial.');
    expect(body.degraded).toBe(false);

    // O payload do modelo carrega as regras duras e a FAQ do banco.
    const system = lastSystemPrompt();
    expect(system).toContain('Responda SOMENTE com base na FAQ oficial');
    expect(system).toContain('NÃO adivinhe');
    expect(system).toContain('suporte@smartatende.com');
    expect(system).toContain(ACTIVE_QUESTION);
    expect(system).toContain('Resposta oficial de suporte.');

    // Custo contabilizado como uso do suporte (sem conversa persistida).
    const usage = await prisma.aIUsage.findFirst({
      where: { tenantId: tenantActiveId },
      orderBy: { createdAt: 'desc' },
    });
    expect(usage?.userId).toBe(userId);
    expect(usage?.conversationId).toBeNull();
    expect(usage?.promptTokens).toBe(12);
    expect(usage?.completionTokens).toBe(5);
    expect(usage?.model).toBe('gpt-4o-mini');
  });

  it('FAQ inativa fica FORA do prompt (só a ativa viaja para o modelo)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId));
    providerMock.chatCompletion.mockResolvedValue({
      content: 'Ok.',
      usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
    });

    const response = await POST(supportRequest([{ role: 'user', content: 'Teste' }]));
    expect(response.status).toBe(200);
    const system = lastSystemPrompt();
    expect(system).toContain(ACTIVE_QUESTION);
    expect(system).not.toContain(INACTIVE_QUESTION);
    expect(system).not.toContain('Não deve aparecer.');
  });

  it('usuário SEM assinatura ativa ainda recebe 200 (suporte é para todos)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantNoSubId));
    providerMock.chatCompletion.mockResolvedValue({
      content: 'Sem plano, com suporte.',
      usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
    });

    const response = await POST(supportRequest([{ role: 'user', content: 'Ajuda?' }]));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { content: string };
    expect(body.content).toContain('Sem plano, com suporte.');
  });

  it('LLM fora do ar → 200 degraded com o canal humano certo (e-mail, não "WhatsApp comercial")', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId));
    providerMock.chatCompletion.mockRejectedValue(new Error('Servidor da API indisponível (500)'));

    const usageBefore = await prisma.aIUsage.count({ where: { tenantId: tenantActiveId } });
    const response = await POST(supportRequest([{ role: 'user', content: 'Ajuda?' }]));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { content: string; degraded: boolean };
    expect(body.degraded).toBe(true);
    expect(body.content).toContain('suporte@smartatende.com');
    // O fallback genérico do agente fala de "WhatsApp comercial" — canal do
    // ATENDIMENTO dos clientes finais, não do suporte do SaaS. A rota
    // substitui pela mensagem própria do suporte (spec §33).
    expect(body.content).not.toContain('WhatsApp comercial');
    // Fallback sem usage → nada é contabilizado como uso da IA.
    expect(await prisma.aIUsage.count({ where: { tenantId: tenantActiveId } })).toBe(usageBefore);
  });

  it('rate limit por usuário → 429 após o limite da janela', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantActiveId, rateLimitUserId));
    providerMock.chatCompletion.mockResolvedValue({
      content: 'ok',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    });

    let status = 200;
    // Limite é 30/janela por usuário; este teste usa um usuário FRESCO (a
    // chave do rate limit é por user.id) — o loop chega no 429 sem depender
    // das chamadas anteriores do arquivo.
    for (let i = 0; i < 35 && status !== 429; i++) {
      status = (await POST(supportRequest([{ role: 'user', content: 'oi' }]))).status;
    }
    expect(status).toBe(429);
  }, 30000);

  it('rate limit por IP para visitantes → 429 após o limite da janela, sem AIUsage', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    // IP FRESCO (os testes anônimos acima usaram 203.0.113.10/11 — a chave
    // do rate limit anônimo é por IP).
    authMock.getClientIp.mockResolvedValue('10.99.0.1');
    providerMock.chatCompletion.mockResolvedValue({
      content: 'ok',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    });
    const usageBefore = await prisma.aIUsage.count({ where: { tenantId: tenantActiveId } });

    let status = 200;
    for (let i = 0; i < 35 && status !== 429; i++) {
      status = (await POST(supportRequest([{ role: 'user', content: 'oi' }]))).status;
    }
    expect(status).toBe(429);
    // As 30 chamadas 200 do loop eram anônimas: nada entra no AIUsage.
    expect(await prisma.aIUsage.count({ where: { tenantId: tenantActiveId } })).toBe(usageBefore);
  }, 30000);
});
