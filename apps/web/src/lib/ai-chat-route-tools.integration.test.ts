/**
 * Gate das tools no chat do painel (Fase 6): banco REAL (Postgres do
 * compose), sem rede. runAgentTurn é mockado para CAPTURAR o input —
 * o que testamos é o gate em si, com hasAgentKnowledge/buildAgentToolSet
 * REAIS: tenant com dados de negócio (Service/workingHours) recebe
 * tools no turno; tenant sem dados segue SEM tools (paridade com o
 * atendimento do WhatsApp, reply-core).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

const agentCoreMock = vi.hoisted(() => ({ runAgentTurn: vi.fn() }));
vi.mock('@/lib/ai/agent-core', () => agentCoreMock);

import { prisma } from '@smartatende/database';
import { POST } from '@/app/api/painel/ai/chat/route';

const runId = randomUUID().slice(0, 8);

let tenantWithKnowledgeId = '';
let tenantWithoutKnowledgeId = '';
let userId = '';

function sessionFixture(tenantId: string, tenantName: string) {
  return {
    id: userId,
    name: 'User Teste',
    email: `tools-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `tools-${runId}`,
      name: tenantName,
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function chatRequest(): Request {
  return new Request('http://localhost/api/painel/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Quais serviços vocês oferecem?' }],
    }),
  });
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const [tenantA, tenantB, user] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `tools-a-${runId}`, name: 'Tools Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `tools-b-${runId}`, name: 'Tools Tenant B', planId: starter.id },
    }),
    prisma.user.create({
      data: { email: `tools-${runId}@teste.local`, name: 'User Teste', passwordHash: null },
    }),
  ]);
  tenantWithKnowledgeId = tenantA.id;
  tenantWithoutKnowledgeId = tenantB.id;
  userId = user.id;

  await Promise.all([
    prisma.subscription.create({
      data: { tenantId: tenantWithKnowledgeId, planId: starter.id, status: 'ACTIVE' },
    }),
    prisma.subscription.create({
      data: { tenantId: tenantWithoutKnowledgeId, planId: starter.id, status: 'ACTIVE' },
    }),
  ]);

  // Dados de negócio do tenant A → hasAgentKnowledge = true (gate real).
  await Promise.all([
    prisma.service.create({
      data: { tenantId: tenantWithKnowledgeId, name: 'Limpeza', active: true, sortOrder: 0 },
    }),
    prisma.tenant.update({
      where: { id: tenantWithKnowledgeId },
      data: { workingHours: 'Segunda a sexta, 8h às 18h.' },
    }),
  ]);
});

afterAll(async () => {
  await prisma.aIUsage.deleteMany({
    where: { tenantId: { in: [tenantWithKnowledgeId, tenantWithoutKnowledgeId] } },
  });
  await prisma.aiChatMessage.deleteMany({
    where: {
      conversation: { tenantId: { in: [tenantWithKnowledgeId, tenantWithoutKnowledgeId] } },
    },
  });
  await prisma.aiChatConversation.deleteMany({
    where: { tenantId: { in: [tenantWithKnowledgeId, tenantWithoutKnowledgeId] } },
  });
  await prisma.aIAgent.deleteMany({
    where: { tenantId: { in: [tenantWithKnowledgeId, tenantWithoutKnowledgeId] } },
  });
  await prisma.subscription.deleteMany({
    where: { tenantId: { in: [tenantWithKnowledgeId, tenantWithoutKnowledgeId] } },
  });
  await prisma.tenant.deleteMany({
    where: { id: { in: [tenantWithKnowledgeId, tenantWithoutKnowledgeId] } },
  });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('gate de tools no POST /api/painel/ai/chat', () => {
  it('tenant COM dados de negócio → runAgentTurn recebe tools', async () => {
    authMock.getCurrentUser.mockResolvedValue(
      sessionFixture(tenantWithKnowledgeId, 'Tools Tenant A'),
    );
    agentCoreMock.runAgentTurn.mockResolvedValue({
      content: 'Oferecemos limpeza e clareamento.',
      model: null,
      usage: null,
      degraded: false,
      errorMessage: null,
      handoff: false,
    });

    const response = await POST(chatRequest());
    expect(response.status).toBe(200);

    expect(agentCoreMock.runAgentTurn).toHaveBeenCalledTimes(1);
    const input = agentCoreMock.runAgentTurn.mock.calls[0]?.[0] as {
      tools?: { definitions: unknown[] };
    };
    expect(input.tools).toBeDefined();
    expect(input.tools?.definitions.length).toBeGreaterThan(0);
  });

  it('tenant SEM dados de negócio → turno SEM tools (paridade com o WhatsApp)', async () => {
    authMock.getCurrentUser.mockResolvedValue(
      sessionFixture(tenantWithoutKnowledgeId, 'Tools Tenant B'),
    );
    agentCoreMock.runAgentTurn.mockResolvedValue({
      content: 'Posso ajudar com mais alguma coisa?',
      model: null,
      usage: null,
      degraded: false,
      errorMessage: null,
      handoff: false,
    });

    const response = await POST(chatRequest());
    expect(response.status).toBe(200);

    const calls = agentCoreMock.runAgentTurn.mock.calls;
    const input = calls[calls.length - 1]?.[0] as { tools?: unknown };
    expect(input.tools).toBeUndefined();
  });
});
