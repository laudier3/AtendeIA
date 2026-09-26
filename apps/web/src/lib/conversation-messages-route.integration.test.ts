/**
 * Rota GET /api/painel/conversas/[id]/messages (Fase 6): banco REAL
 * (Postgres do compose), sem rede — a rota do polling de 3s. 401 sem
 * sessão, 400 id inválido, 200 com status de entrega (ticks), 404
 * cobre IDOR (outro tenant) E conversa deletada (o client para o poll).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { prisma } from '@smartatende/database';
import { GET } from '@/app/api/painel/conversas/[id]/messages/route';

const runId = randomUUID().slice(0, 8);

let tenantAId = '';
let tenantBId = '';
let conversationId = '';
let conversationDeletedId = '';
let otherTenantConversationId = '';

function sessionFixture(tenantId: string) {
  return {
    id: `user-${runId}`,
    name: 'User Teste',
    email: `poll-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `poll-${runId}`,
      name: 'Poll Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function getRequest(conversationId: string): Request {
  return new Request(`http://localhost/api/painel/conversas/${conversationId}/messages`);
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const [tenantA, tenantB] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `poll-a-${runId}`, name: 'Poll Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `poll-b-${runId}`, name: 'Poll Tenant B', planId: starter.id },
    }),
  ]);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;

  const contact = await prisma.contact.create({
    data: { tenantId: tenantAId, name: 'Cliente Poll', phone: '5511900000006', type: 'LEAD' },
  });

  const conversation = await prisma.conversation.create({
    data: { tenantId: tenantAId, contactId: contact.id, status: 'OPEN' },
  });
  conversationId = conversation.id;

  const deleted = await prisma.conversation.create({
    data: { tenantId: tenantAId, contactId: contact.id, status: 'OPEN', deletedAt: new Date() },
  });
  conversationDeletedId = deleted.id;

  const other = await prisma.conversation.create({
    data: { tenantId: tenantBId, contactId: contact.id, status: 'OPEN' },
  });
  otherTenantConversationId = other.id;

  await prisma.message.createMany({
    data: [
      {
        conversationId: conversationId,
        direction: 'INBOUND',
        body: 'Olá!',
        createdAt: new Date('2026-01-01T10:00:00Z'),
      },
      {
        conversationId: conversationId,
        direction: 'OUTBOUND',
        body: 'Olá! Como posso ajudar?',
        deliveryStatus: 'DELIVERED',
        deliveredAt: new Date('2026-01-01T10:01:00Z'),
        createdAt: new Date('2026-01-01T10:01:00Z'),
      },
    ],
  });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
  await prisma.$disconnect();
});

describe('GET /api/painel/conversas/[id]/messages', () => {
  it('sem sessão → 401', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    expect(
      (await GET(getRequest(conversationId), { params: Promise.resolve({ id: conversationId }) }))
        .status,
    ).toBe(401);
  });

  it('id não-UUID → 400', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    expect((await GET(getRequest('abc'), { params: Promise.resolve({ id: 'abc' }) })).status).toBe(
      400,
    );
  });

  it('200 com as mensagens em ordem e status de entrega (ticks)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const response = await GET(getRequest(conversationId), {
      params: Promise.resolve({ id: conversationId }),
    });
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      messages: Array<{
        direction: string;
        body: string;
        deliveryStatus: string | null;
        deliveredAt: string | null;
        readAt: string | null;
      }>;
    };
    expect(body.messages.map((m) => m.direction)).toEqual(['INBOUND', 'OUTBOUND']);
    expect(body.messages[1]?.deliveryStatus).toBe('DELIVERED');
    expect(body.messages[1]?.deliveredAt).not.toBeNull();
    expect(body.messages[0]?.deliveryStatus).toBeNull();
  });

  it('conversa de OUTRO tenant → 404 (anti-IDOR)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const response = await GET(getRequest(otherTenantConversationId), {
      params: Promise.resolve({ id: otherTenantConversationId }),
    });
    expect(response.status).toBe(404);
  });

  it('conversa deletada → 404 (o client usa para parar o poll)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const response = await GET(getRequest(conversationDeletedId), {
      params: Promise.resolve({ id: conversationDeletedId }),
    });
    expect(response.status).toBe(404);
  });
});
