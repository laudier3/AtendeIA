/**
 * Rota POST /api/painel/notifications (marcar como lida ao visualizar o
 * sino): banco REAL (Postgres do compose), sem rede. 401 sem sessão;
 * POST transiciona TODAS as UNREAD do tenant → OPEN, NUNCA toca
 * AWAITING_HUMAN (pedido de humano persiste no sino), deletada ou
 * conversa de outro tenant — e devolve a lista fresca de não lidas
 * (só as que sobraram) para o client aplicar sem esperar o polling.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { prisma } from '@smartatende/database';
import { POST } from '@/app/api/painel/notifications/route';

const runId = randomUUID().slice(0, 8);

let tenantAId = '';
let tenantBId = '';
let awaitingId = '';
let otherTenantUnreadId = '';

function sessionFixture(tenantId: string) {
  return {
    id: `user-${runId}`,
    name: 'User Teste',
    email: `notif-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `notif-${runId}`,
      name: 'Notif Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

async function statusOf(conversationId: string) {
  const row = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: { status: true },
  });
  return row.status;
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const [tenantA, tenantB] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `notif-a-${runId}`, name: 'Notif Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `notif-b-${runId}`, name: 'Notif Tenant B', planId: starter.id },
    }),
  ]);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;

  const contact = await prisma.contact.create({
    data: { tenantId: tenantAId, name: 'Cliente Notif', phone: '5511900000007', type: 'LEAD' },
  });

  // Duas UNREAD (serão marcadas), uma AWAITING_HUMAN (persiste no sino),
  // uma UNREAD deletada (não revive) e uma UNREAD de OUTRO tenant.
  const [awaiting, other] = await Promise.all([
    prisma.conversation.create({
      data: { tenantId: tenantAId, contactId: contact.id, status: 'AWAITING_HUMAN' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantBId, contactId: contact.id, status: 'UNREAD' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantAId, contactId: contact.id, status: 'UNREAD' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantAId, contactId: contact.id, status: 'UNREAD' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantAId, contactId: contact.id, status: 'UNREAD', deletedAt: new Date() },
    }),
  ]);
  awaitingId = awaiting.id;
  otherTenantUnreadId = other.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
  await prisma.$disconnect();
});

describe('POST /api/painel/notifications', () => {
  it('sem sessão → 401', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    expect((await POST()).status).toBe(401);
  });

  it('marca TODAS as UNREAD do tenant → OPEN e devolve só as AWAITING_HUMAN restantes', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const response = await POST();
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      unread: Array<{ id: string; lastMessageAt: string; contactName: string }>;
    };
    // As 2 UNREAD saíram do sino; só a AWAITING_HUMAN persiste.
    expect(body.unread).toHaveLength(1);
    const [first] = body.unread;
    expect(first?.id).toBe(awaitingId);
    expect(first?.contactName).toBe('Cliente Notif');
    expect(first?.lastMessageAt).toBeTruthy();
  });

  it('AWAITING_HUMAN fica intocada e conversa de OUTRO tenant não transiciona', async () => {
    expect(await statusOf(awaitingId)).toBe('AWAITING_HUMAN');
    expect(await statusOf(otherTenantUnreadId)).toBe('UNREAD');
  });

  it('repetida é idempotente: não marca de novo e a lista segue só com a AWAITING_HUMAN', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const response = await POST();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { unread: unknown[] };
    expect(body.unread).toHaveLength(1); // só a AWAITING_HUMAN segue no sino
  });
});
