/**
 * markConversationRead (Fase 6): banco REAL (Postgres do compose), sem
 * rede. A abertura da conversa no painel transiciona SÓ UNREAD → OPEN —
 * AWAITING_HUMAN/HUMAN_ACTIVE/RESOLVED/OPEN/deletada e conversa de
 * outro tenant ficam intocadas (updateMany condicional escopado por
 * tenantId).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import {
  markAllUnreadConversationsRead,
  markConversationRead,
} from '@/lib/whatsapp/conversation-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

let tenantA = '';
let tenantB = '';
let conversationUnread = '';
let conversationAwaiting = '';
let conversationHumanActive = '';
let conversationResolved = '';
let conversationOpen = '';
let conversationDeleted = '';
let conversationOtherTenant = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const a = await prisma.tenant.create({
    data: { slug: `markread-a-${runId}`, name: 'MarkRead A', planId: starter.id },
  });
  tenantA = a.id;
  tenantIds.push(a.id);

  const b = await prisma.tenant.create({
    data: { slug: `markread-b-${runId}`, name: 'MarkRead B', planId: starter.id },
  });
  tenantB = b.id;
  tenantIds.push(b.id);

  const contact = await prisma.contact.create({
    data: { tenantId: tenantA, name: 'Cliente MarkRead', phone: '5511900000003', type: 'LEAD' },
  });

  const [unread, awaiting, humanActive, resolved, open, deleted, other] = await Promise.all([
    prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'UNREAD' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'AWAITING_HUMAN' },
    }),
    prisma.conversation.create({
      data: {
        tenantId: tenantA,
        contactId: contact.id,
        status: 'HUMAN_ACTIVE',
        lastHumanMessageAt: new Date(),
      },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'RESOLVED' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'OPEN' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'UNREAD', deletedAt: new Date() },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantB, contactId: contact.id, status: 'UNREAD' },
    }),
  ]);
  conversationUnread = unread.id;
  conversationAwaiting = awaiting.id;
  conversationHumanActive = humanActive.id;
  conversationResolved = resolved.id;
  conversationOpen = open.id;
  conversationDeleted = deleted.id;
  conversationOtherTenant = other.id;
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

describe('markConversationRead', () => {
  it('UNREAD → OPEN e retorna true', async () => {
    expect(await markConversationRead(tenantA, conversationUnread)).toBe(true);
    expect(await statusOf(conversationUnread)).toBe('OPEN');
  });

  it('repetida é idempotente: OPEN já lida → false', async () => {
    expect(await markConversationRead(tenantA, conversationUnread)).toBe(false);
    expect(await statusOf(conversationUnread)).toBe('OPEN');
  });

  it('AWAITING_HUMAN fica intocada (pedido de humano persiste no sino)', async () => {
    expect(await markConversationRead(tenantA, conversationAwaiting)).toBe(false);
    expect(await statusOf(conversationAwaiting)).toBe('AWAITING_HUMAN');
  });

  it('HUMAN_ACTIVE fica intocada (abrir o sino não acorda a IA)', async () => {
    expect(await markConversationRead(tenantA, conversationHumanActive)).toBe(false);
    expect(await statusOf(conversationHumanActive)).toBe('HUMAN_ACTIVE');
  });

  it('RESOLVED e OPEN ficam intocadas', async () => {
    expect(await markConversationRead(tenantA, conversationResolved)).toBe(false);
    expect(await markConversationRead(tenantA, conversationOpen)).toBe(false);
    expect(await statusOf(conversationResolved)).toBe('RESOLVED');
    expect(await statusOf(conversationOpen)).toBe('OPEN');
  });

  it('conversa deletada não revive', async () => {
    expect(await markConversationRead(tenantA, conversationDeleted)).toBe(false);
    expect(await statusOf(conversationDeleted)).toBe('UNREAD');
  });

  it('conversa de OUTRO tenant não transiciona', async () => {
    expect(await markConversationRead(tenantA, conversationOtherTenant)).toBe(false);
    expect(await statusOf(conversationOtherTenant)).toBe('UNREAD');
  });
});

describe('markAllUnreadConversationsRead', () => {
  let unreadA = '';
  let unreadB = '';
  let awaitingFresh = '';
  let humanActiveFresh = '';
  let deletedFresh = '';
  let unreadOtherTenant = '';

  beforeAll(async () => {
    const contact = await prisma.contact.findFirstOrThrow({ where: { tenantId: tenantA } });
    const [a, b, awaiting, humanActive, deleted, other] = await Promise.all([
      prisma.conversation.create({
        data: { tenantId: tenantA, contactId: contact.id, status: 'UNREAD' },
      }),
      prisma.conversation.create({
        data: { tenantId: tenantA, contactId: contact.id, status: 'UNREAD' },
      }),
      prisma.conversation.create({
        data: { tenantId: tenantA, contactId: contact.id, status: 'AWAITING_HUMAN' },
      }),
      prisma.conversation.create({
        data: {
          tenantId: tenantA,
          contactId: contact.id,
          status: 'HUMAN_ACTIVE',
          lastHumanMessageAt: new Date(),
        },
      }),
      prisma.conversation.create({
        data: { tenantId: tenantA, contactId: contact.id, status: 'UNREAD', deletedAt: new Date() },
      }),
      prisma.conversation.create({
        data: { tenantId: tenantB, contactId: contact.id, status: 'UNREAD' },
      }),
    ]);
    unreadA = a.id;
    unreadB = b.id;
    awaitingFresh = awaiting.id;
    humanActiveFresh = humanActive.id;
    deletedFresh = deleted.id;
    unreadOtherTenant = other.id;
  });

  it('marca TODAS as UNREAD do tenant → OPEN e retorna o count', async () => {
    expect(await markAllUnreadConversationsRead(tenantA)).toBe(2);
    expect(await statusOf(unreadA)).toBe('OPEN');
    expect(await statusOf(unreadB)).toBe('OPEN');
  });

  it('AWAITING_HUMAN, HUMAN_ACTIVE, deletada e conversa de OUTRO tenant ficam intocadas', async () => {
    expect(await statusOf(awaitingFresh)).toBe('AWAITING_HUMAN');
    expect(await statusOf(humanActiveFresh)).toBe('HUMAN_ACTIVE');
    expect(await statusOf(deletedFresh)).toBe('UNREAD');
    expect(await statusOf(unreadOtherTenant)).toBe('UNREAD');
  });

  it('repetida é idempotente: sem UNREAD ativas → 0', async () => {
    expect(await markAllUnreadConversationsRead(tenantA)).toBe(0);
  });
});
