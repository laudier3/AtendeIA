/**
 * Isolamento de tenant na camada de analytics do painel (spec: nunca
 * confiar no frontend para autorização — TODA query é escopada pelo
 * tenantId da sessão, e este teste prova que dados do Tenant B jamais
 * vazam para consultas do Tenant A).
 *
 * Banco REAL (projeto `security` do Vitest, globalSetup exige Postgres).
 * Mocks mínimos apenas para o módulo rodar fora do runtime do Next:
 * `server-only` (não-React), `next/navigation` (redirect) e `@/lib/auth`
 * (getCurrentUser usa next/headers — não é exercitado aqui; a sessão
 * real é coberta pelo teste de login/security do proxy).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock('@/lib/auth', () => ({
  getCurrentUser: async () => null,
}));

import { prisma } from '@smartatende/database';
import { markAllUnreadConversationsRead } from '@/lib/whatsapp/conversation-core';
import {
  getContacts,
  getConversationDetail,
  getConversationsPerDay,
  getDashboardStats,
  getIndicators,
  getRecentConversations,
  getReportsData,
  getTenantSettings,
  getUnreadConversations,
  getUnreadCount,
  searchConversations,
} from '@/lib/analytics';

const runId = randomUUID().slice(0, 8);
const nameA = `Contato A ${runId}`;
const nameB = `Lead B ${runId}`;
const previewA = `preview-a-${runId}`;
const previewB = `privado-b-${runId}`;

let tenantAId = '';
let tenantBId = '';
let contactAId = '';
let contactBId = '';
let conversationAId = '';
let conversationB1Id = '';
let conversationB2Id = '';
const conversationIds: string[] = [];

beforeAll(async () => {
  const starter = await prisma.plan.findUnique({ where: { code: 'STARTER' } });
  if (!starter) throw new Error('Seed ausente — rode `npm run db:seed` antes dos testes.');

  const [tenantA, tenantB] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `dash-a-${runId}`, name: 'Dash Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `dash-b-${runId}`, name: 'Dash Tenant B', planId: starter.id },
    }),
  ]);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;

  const [contactA, contactB] = await Promise.all([
    prisma.contact.create({
      data: {
        tenantId: tenantAId,
        name: nameA,
        phone: `551198000${runId.slice(0, 4)}1`,
        type: 'CLIENT',
      },
    }),
    prisma.contact.create({
      data: {
        tenantId: tenantBId,
        name: nameB,
        phone: `551198000${runId.slice(0, 4)}2`,
        type: 'LEAD',
      },
    }),
  ]);
  contactAId = contactA.id;
  contactBId = contactB.id;

  const now = new Date();
  const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  // Tenant A: 1 conversa OPEN com 1 mensagem inbound (sem resposta ainda).
  const conversationA = await prisma.conversation.create({
    data: {
      tenantId: tenantAId,
      contactId: contactAId,
      status: 'OPEN',
      lastMessagePreview: previewA,
      lastMessageAt: minutesAgo(10),
      createdAt: minutesAgo(12),
    },
  });
  conversationAId = conversationA.id;
  conversationIds.push(conversationAId);
  await prisma.message.create({
    data: {
      conversationId: conversationAId,
      direction: 'INBOUND',
      body: 'Olá, gostaria de agendar um horário.',
      createdAt: minutesAgo(11),
    },
  });

  // Tenant B: 2 conversas (1 UNREAD + 1 RESOLVED), mensagens com resposta
  // e 1 pagamento PAID — nada disso pode aparecer em nenhuma query de A.
  const [conversationB1, conversationB2] = await Promise.all([
    prisma.conversation.create({
      data: {
        tenantId: tenantBId,
        contactId: contactBId,
        status: 'UNREAD',
        lastMessagePreview: previewB,
        lastMessageAt: minutesAgo(5),
        createdAt: minutesAgo(30),
      },
    }),
    prisma.conversation.create({
      data: {
        tenantId: tenantBId,
        contactId: contactBId,
        status: 'RESOLVED',
        rating: 5,
        lastMessagePreview: 'Tudo certo, obrigado!',
        lastMessageAt: minutesAgo(60),
        createdAt: minutesAgo(70),
      },
    }),
  ]);
  conversationB1Id = conversationB1.id;
  conversationB2Id = conversationB2.id;
  conversationIds.push(conversationB1Id, conversationB2Id);

  await Promise.all([
    prisma.message.create({
      data: {
        conversationId: conversationB1Id,
        direction: 'INBOUND',
        body: 'Preciso de ajuda agora.',
        createdAt: minutesAgo(20),
      },
    }),
    prisma.message.create({
      data: {
        conversationId: conversationB1Id,
        direction: 'OUTBOUND',
        body: 'Já estamos cuidando disso.',
        createdAt: minutesAgo(19),
      },
    }),
    prisma.message.create({
      data: {
        conversationId: conversationB2Id,
        direction: 'INBOUND',
        body: 'Como faço para pagar?',
        createdAt: minutesAgo(65),
      },
    }),
    prisma.message.create({
      data: {
        conversationId: conversationB2Id,
        direction: 'OUTBOUND',
        body: 'Envie o pix no link abaixo.',
        createdAt: minutesAgo(64),
      },
    }),
    prisma.payment.create({
      data: {
        tenantId: tenantBId,
        contactId: contactBId,
        amountCents: 99_900,
        status: 'PAID',
        method: 'pix',
        paidAt: minutesAgo(40),
      },
    }),
  ]);
});

describe('isolamento de tenant na camada de analytics (banco real)', () => {
  it('KPIs do tenant A não contam leads/vendas/receita de B', async () => {
    const statsA = await getDashboardStats(tenantAId);
    expect(statsA.conversations.current).toBe(1);
    expect(statsA.leads.current).toBe(0); // o LEAD de B não vaza
    expect(statsA.sales.current).toBe(0); // o pagamento de B não vaza
    expect(statsA.revenue.current).toBe(0);

    // Controle: B enxerga apenas os próprios números.
    const statsB = await getDashboardStats(tenantBId);
    expect(statsB.conversations.current).toBe(2);
    expect(statsB.leads.current).toBe(1);
    expect(statsB.sales.current).toBe(1);
    expect(statsB.revenue.current).toBe(99_900);
  });

  it('conversas recentes e por dia de A excluem B', async () => {
    const recentA = await getRecentConversations(tenantAId, 10);
    expect(recentA).toHaveLength(1);
    expect(recentA[0]?.contactName).toBe(nameA);
    expect(recentA[0]?.lastMessagePreview).toBe(previewA);

    const bucketsA = await getConversationsPerDay(tenantAId, 7);
    expect(bucketsA.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(1);

    const bucketsB = await getConversationsPerDay(tenantBId, 7);
    expect(bucketsB.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(2);
  });

  it('detalhe de conversa: A recebe null ao pedir a conversa de B (IDOR)', async () => {
    const own = await getConversationDetail(tenantAId, conversationAId);
    expect(own).not.toBeNull();
    expect(own?.contact.name).toBe(nameA);

    const foreign = await getConversationDetail(tenantAId, conversationB1Id);
    expect(foreign).toBeNull();

    const control = await getConversationDetail(tenantBId, conversationB1Id);
    expect(control?.id).toBe(conversationB1Id);
  });

  it('não lidas: o UNREAD de B não aparece para A (e vice-versa no controle)', async () => {
    const unreadA = await getUnreadConversations(tenantAId);
    expect(unreadA).toHaveLength(0);
    expect(await getUnreadCount(tenantAId)).toBe(0);

    const unreadB = await getUnreadConversations(tenantBId);
    expect(unreadB).toHaveLength(1);
    expect(unreadB[0]?.contactName).toBe(nameB);
    expect(await getUnreadCount(tenantBId)).toBe(1);
  });

  it('busca de conversas nunca atravessa tenants', async () => {
    const hitsInA = await searchConversations(tenantAId, nameB, 'ALL');
    expect(hitsInA).toHaveLength(0);

    const hitsInB = await searchConversations(tenantBId, nameB, 'ALL');
    expect(hitsInB).toHaveLength(2);

    // Busca pelo runId comum: A só encontra os próprios registros.
    const byRunIdA = await searchConversations(tenantAId, runId, 'ALL');
    expect(byRunIdA).toHaveLength(1);
    expect(byRunIdA[0]?.contactName).toBe(nameA);
  });

  it('lista de contatos e indicadores são escopados por tenant', async () => {
    const contactsA = await getContacts(tenantAId, 'ALL');
    expect(contactsA).toHaveLength(1);
    expect(contactsA[0]?.name).toBe(nameA);
    expect(await getContacts(tenantAId, 'LEAD')).toHaveLength(0);

    const indicatorsA = await getIndicators(tenantAId);
    expect(indicatorsA.responseRate.total).toBe(1); // só a conversa de A com inbound
    expect(indicatorsA.responseRate.answered).toBe(0);
    expect(indicatorsA.avgResponseMinutes).toBeNull(); // sem outbound em A

    const indicatorsB = await getIndicators(tenantBId);
    expect(indicatorsB.responseRate.total).toBe(2);
    expect(indicatorsB.responseRate.answered).toBe(2);
  });

  it('relatório (12 semanas) e configurações nunca vazam dados de B para A', async () => {
    const reportsA = await getReportsData(tenantAId);
    expect(reportsA.totals.conversations).toBe(1);
    expect(reportsA.totals.messagesInbound).toBe(1);
    expect(reportsA.totals.messagesOutbound).toBe(0);
    expect(reportsA.totals.revenueCents).toBe(0);
    expect(reportsA.topContacts.map((contact) => contact.name)).toEqual([nameA]);

    const reportsB = await getReportsData(tenantBId);
    expect(reportsB.totals.conversations).toBe(2);
    expect(reportsB.totals.revenueCents).toBe(99_900);
    expect(reportsB.topContacts[0]?.name).toBe(nameB);

    expect((await getTenantSettings(tenantAId))?.name).toBe('Dash Tenant A');
    expect((await getTenantSettings(tenantBId))?.name).toBe('Dash Tenant B');
  });

  it('sino: HUMAN_ACTIVE (atendimento humano) conta como não lida e persiste após "marcar todas"', async () => {
    // Último teste do arquivo: cria a conversa AQUI para não mexer nos
    // contadores dos testes anteriores.
    const humanActive = await prisma.conversation.create({
      data: {
        tenantId: tenantAId,
        contactId: contactAId,
        status: 'HUMAN_ACTIVE',
        lastHumanMessageAt: new Date(),
        lastMessagePreview: 'atendimento humano em andamento',
      },
    });

    // O sino inclui HUMAN_ACTIVE: o atendente precisa ver a conversa.
    const unread = await getUnreadConversations(tenantAId);
    expect(unread).toHaveLength(1);
    expect(unread[0]?.id).toBe(humanActive.id);
    expect(await getUnreadCount(tenantAId)).toBe(1);

    // "Marcar todas como lidas" só transiciona UNREAD → OPEN: o pedido de
    // humano persiste no sino e a IA continua bloqueada.
    expect(await markAllUnreadConversationsRead(tenantAId)).toBe(0);
    const after = await prisma.conversation.findUniqueOrThrow({
      where: { id: humanActive.id },
      select: { status: true },
    });
    expect(after.status).toBe('HUMAN_ACTIVE');
    expect(await getUnreadCount(tenantAId)).toBe(1);

    await prisma.conversation.deleteMany({ where: { id: humanActive.id } });
  });
});

afterAll(async () => {
  // Limpeza: remove apenas o que este teste criou (slugs/runId únicos).
  await prisma.payment.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
  await prisma.message.deleteMany({ where: { conversationId: { in: conversationIds } } });
  await prisma.conversation.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
  await prisma.contact.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
  await prisma.$disconnect();
});
