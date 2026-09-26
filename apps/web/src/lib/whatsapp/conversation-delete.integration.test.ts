/**
 * Soft delete de conversa (Fase 6): banco REAL (Postgres do compose),
 * sem rede. A conversa deletada some de TODOS os read paths do painel
 * (lista, busca, sino, contagem, detalhe, feed de polling), não revive
 * com markConversationRead e o inbound pós-delete abre conversa NOVA.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { prisma } from '@smartatende/database';
import {
  getConversationDetail,
  getConversationMessagesWithStatus,
  getRecentConversations,
  getUnreadCount,
  searchConversations,
} from '@/lib/analytics';
import {
  getOrCreateOpenConversation,
  markConversationRead,
} from '@/lib/whatsapp/conversation-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

let tenantA = '';
let contactId = '';
let conversationDeleted = '';
let conversationAlive = '';

/** Espelho exato do updateMany da action deleteConversationAction. */
async function softDelete(tenantId: string, conversationId: string): Promise<number> {
  const result = await prisma.conversation.updateMany({
    where: { id: conversationId, tenantId, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  return result.count;
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const a = await prisma.tenant.create({
    data: { slug: `delete-a-${runId}`, name: 'Delete A', planId: starter.id },
  });
  tenantA = a.id;
  tenantIds.push(a.id);

  const contact = await prisma.contact.create({
    data: { tenantId: tenantA, name: 'Cliente Delete', phone: '5511900000004', type: 'LEAD' },
  });
  contactId = contact.id;

  // Conversa UNREAD com mensagens — entra no sino e no feed.
  const toDelete = await prisma.conversation.create({
    data: { tenantId: tenantA, contactId: contact.id, status: 'UNREAD' },
  });
  conversationDeleted = toDelete.id;
  await prisma.message.create({
    data: {
      conversationId: toDelete.id,
      direction: 'INBOUND',
      body: 'Mensagem da conversa que será apagada',
    },
  });

  // Conversa viva de OUTRO contato — prova que os filtros continuam
  // retornando o resto E não interfere no "inbound abre conversa nova".
  const aliveContact = await prisma.contact.create({
    data: { tenantId: tenantA, name: 'Cliente Vivo', phone: '5511900000005', type: 'LEAD' },
  });
  const alive = await prisma.conversation.create({
    data: { tenantId: tenantA, contactId: aliveContact.id, status: 'OPEN' },
  });
  conversationAlive = alive.id;

  expect(await softDelete(tenantA, conversationDeleted)).toBe(1);
  // Repetição da action é no-op (o where exige deletedAt: null).
  expect(await softDelete(tenantA, conversationDeleted)).toBe(0);
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

describe('conversa deletada', () => {
  it('some da busca e da lista de recentes (a viva permanece)', async () => {
    const results = await searchConversations(tenantA, '', 'ALL');
    expect(results.map((c) => c.id)).toContain(conversationAlive);
    expect(results.map((c) => c.id)).not.toContain(conversationDeleted);

    const recent = await getRecentConversations(tenantA, 50);
    expect(recent.map((c) => c.id)).toContain(conversationAlive);
    expect(recent.map((c) => c.id)).not.toContain(conversationDeleted);
  });

  it('não conta no sino (UNREAD → deletada some da contagem)', async () => {
    expect(await getUnreadCount(tenantA)).toBe(0);
  });

  it('detalhe vira null (página → notFound) e feed de polling vira null (poll para)', async () => {
    expect(await getConversationDetail(tenantA, conversationDeleted)).toBeNull();
    expect(await getConversationMessagesWithStatus(tenantA, conversationDeleted)).toBeNull();
  });

  it('markConversationRead nunca revive deletada', async () => {
    expect(await markConversationRead(tenantA, conversationDeleted)).toBe(false);
    const row = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversationDeleted },
      select: { status: true, deletedAt: true },
    });
    expect(row.status).toBe('UNREAD');
    expect(row.deletedAt).not.toBeNull();
  });

  it('inbound pós-delete abre conversa NOVA do mesmo contato', async () => {
    const reopened = await getOrCreateOpenConversation(tenantA, contactId);
    expect(reopened.id).not.toBe(conversationDeleted);
    expect(reopened.status).toBe('OPEN');

    // A nova conversa é visível nos read paths (só a deletada some).
    expect(await getConversationDetail(tenantA, reopened.id)).not.toBeNull();
  });
});
