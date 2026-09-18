/**
 * Handoff para humano (Fase 6): banco REAL (Postgres do compose), sem
 * rede. Cobre a transição idempotente OPEN/UNREAD → AWAITING_HUMAN com
 * auditoria, a proteção de RESOLVED (não reabre) e o isolamento por
 * tenant (updateMany filtrado por tenantId nunca encosta em conversa
 * alheia).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { markConversationAwaitingHuman } from '@/lib/whatsapp/handoff-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

let tenantA = '';
let tenantB = '';
let conversationOpen = '';
let conversationUnread = '';
let conversationResolved = '';
let conversationOtherTenant = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const a = await prisma.tenant.create({
    data: { slug: `handoff-a-${runId}`, name: 'Handoff A', planId: starter.id },
  });
  tenantA = a.id;
  tenantIds.push(a.id);

  const b = await prisma.tenant.create({
    data: { slug: `handoff-b-${runId}`, name: 'Handoff B', planId: starter.id },
  });
  tenantB = b.id;
  tenantIds.push(b.id);

  const contact = await prisma.contact.create({
    data: { tenantId: tenantA, name: 'Cliente Handoff', phone: '5511900000001', type: 'LEAD' },
  });
  conversationOpen = (
    await prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'OPEN' },
    })
  ).id;
  conversationUnread = (
    await prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'UNREAD' },
    })
  ).id;
  conversationResolved = (
    await prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'RESOLVED' },
    })
  ).id;
  conversationOtherTenant = (
    await prisma.conversation.create({
      data: { tenantId: tenantB, contactId: contact.id, status: 'OPEN' },
    })
  ).id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

async function statusOf(conversationId: string) {
  const row = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: { status: true },
  });
  return row.status;
}

describe('markConversationAwaitingHuman', () => {
  it('OPEN → AWAITING_HUMAN, retorna true e audita com {source, conversationId}', async () => {
    const changed = await markConversationAwaitingHuman(tenantA, conversationOpen, 'keyword');
    expect(changed).toBe(true);
    expect(await statusOf(conversationOpen)).toBe('AWAITING_HUMAN');

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: tenantA, action: 'conversation.handoff' },
    });
    expect(audit.metadata).toEqual({ source: 'keyword', conversationId: conversationOpen });
  });

  it('transição repetida é idempotente: false e SEM novo audit', async () => {
    const auditCount = await prisma.auditLog.count({
      where: { tenantId: tenantA, action: 'conversation.handoff' },
    });
    const changed = await markConversationAwaitingHuman(tenantA, conversationOpen, 'llm');
    expect(changed).toBe(false);
    expect(await statusOf(conversationOpen)).toBe('AWAITING_HUMAN');
    expect(
      await prisma.auditLog.count({ where: { tenantId: tenantA, action: 'conversation.handoff' } }),
    ).toBe(auditCount);
  });

  it('UNREAD também transiciona (sino inclui AWAITING_HUMAN)', async () => {
    expect(await markConversationAwaitingHuman(tenantA, conversationUnread, 'llm')).toBe(true);
    expect(await statusOf(conversationUnread)).toBe('AWAITING_HUMAN');
  });

  it('RESOLVED nunca é reaberto por handoff', async () => {
    expect(await markConversationAwaitingHuman(tenantA, conversationResolved, 'keyword')).toBe(
      false,
    );
    expect(await statusOf(conversationResolved)).toBe('RESOLVED');
  });

  it('conversa de OUTRO tenant não transiciona (updateMany escopado)', async () => {
    expect(await markConversationAwaitingHuman(tenantA, conversationOtherTenant, 'keyword')).toBe(
      false,
    );
    expect(await statusOf(conversationOtherTenant)).toBe('OPEN');
  });
});
