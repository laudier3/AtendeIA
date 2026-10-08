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
import {
  markConversationAwaitingHuman,
  resumeConversationFromHumanActive,
  resumeConversationFromHumanActiveIfExpired,
} from '@/lib/whatsapp/handoff-core';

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

describe('resumeConversationFromHumanActive (retorno da IA — spec §15/§16)', () => {
  let humanActiveFresh = '';
  let awaitingHuman = '';
  let resolvedHuman = '';

  beforeAll(async () => {
    const contact = await prisma.contact.findFirstOrThrow({ where: { tenantId: tenantA } });
    const [fresh, awaiting, resolved] = await Promise.all([
      prisma.conversation.create({
        data: {
          tenantId: tenantA,
          contactId: contact.id,
          status: 'HUMAN_ACTIVE',
          lastHumanMessageAt: new Date(Date.now() - 5 * 60 * 1000),
        },
      }),
      prisma.conversation.create({
        data: { tenantId: tenantA, contactId: contact.id, status: 'AWAITING_HUMAN' },
      }),
      prisma.conversation.create({
        data: { tenantId: tenantA, contactId: contact.id, status: 'RESOLVED' },
      }),
    ]);
    humanActiveFresh = fresh.id;
    awaitingHuman = awaiting.id;
    resolvedHuman = resolved.id;
  });

  it('keyword: HUMAN_ACTIVE → OPEN com audit {conversationId, reason}', async () => {
    expect(await resumeConversationFromHumanActive(tenantA, humanActiveFresh, 'keyword')).toBe(
      true,
    );
    expect(await statusOf(humanActiveFresh)).toBe('OPEN');

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: tenantA, action: 'conversation.resume_ai' },
    });
    expect(audit.metadata).toEqual({ conversationId: humanActiveFresh, reason: 'keyword' });
  });

  it('repetida é idempotente: false e SEM novo audit', async () => {
    const auditCount = await prisma.auditLog.count({
      where: { tenantId: tenantA, action: 'conversation.resume_ai' },
    });
    expect(await resumeConversationFromHumanActive(tenantA, humanActiveFresh, 'panel')).toBe(false);
    expect(await statusOf(humanActiveFresh)).toBe('OPEN');
    expect(
      await prisma.auditLog.count({
        where: { tenantId: tenantA, action: 'conversation.resume_ai' },
      }),
    ).toBe(auditCount);
  });

  it('não toca AWAITING_HUMAN nem RESOLVED', async () => {
    expect(await resumeConversationFromHumanActive(tenantA, awaitingHuman, 'panel')).toBe(false);
    expect(await resumeConversationFromHumanActive(tenantA, resolvedHuman, 'panel')).toBe(false);
    expect(await statusOf(awaitingHuman)).toBe('AWAITING_HUMAN');
    expect(await statusOf(resolvedHuman)).toBe('RESOLVED');
  });

  it('conversa de OUTRO tenant intocada', async () => {
    const contactB = await prisma.contact.create({
      data: { tenantId: tenantB, name: 'Cliente B Handoff', phone: '5511900000002', type: 'LEAD' },
    });
    const foreign = await prisma.conversation.create({
      data: {
        tenantId: tenantB,
        contactId: contactB.id,
        status: 'HUMAN_ACTIVE',
        lastHumanMessageAt: new Date(),
      },
    });
    expect(await resumeConversationFromHumanActive(tenantA, foreign.id, 'panel')).toBe(false);
    expect(await statusOf(foreign.id)).toBe('HUMAN_ACTIVE');
    await prisma.conversation.deleteMany({ where: { id: foreign.id } });
    await prisma.contact.deleteMany({ where: { id: contactB.id } });
  });
});

describe('resumeConversationFromHumanActiveIfExpired (regra dos 60 minutos)', () => {
  let expired = '';
  let fresh = '';

  beforeAll(async () => {
    const contact = await prisma.contact.findFirstOrThrow({ where: { tenantId: tenantA } });
    const [expiredRow, freshRow] = await Promise.all([
      prisma.conversation.create({
        data: {
          tenantId: tenantA,
          contactId: contact.id,
          status: 'HUMAN_ACTIVE',
          lastHumanMessageAt: new Date(Date.now() - 61 * 60 * 1000),
        },
      }),
      prisma.conversation.create({
        data: {
          tenantId: tenantA,
          contactId: contact.id,
          status: 'HUMAN_ACTIVE',
          lastHumanMessageAt: new Date(),
        },
      }),
    ]);
    expired = expiredRow.id;
    fresh = freshRow.id;
  });

  it('timestamp com >= 60 min → transiciona para OPEN e audita reason:window', async () => {
    expect(
      await resumeConversationFromHumanActiveIfExpired(
        tenantA,
        expired,
        new Date(Date.now() - 61 * 60 * 1000),
      ),
    ).toBe(true);
    expect(await statusOf(expired)).toBe('OPEN');

    const audit = await prisma.auditLog.findFirst({
      where: {
        tenantId: tenantA,
        action: 'conversation.resume_ai',
        metadata: { path: ['reason'], equals: 'window' },
      },
    });
    expect(audit?.metadata).toEqual({ conversationId: expired, reason: 'window' });
  });

  it('timestamp fresco → false e a conversa continua HUMAN_ACTIVE', async () => {
    expect(await resumeConversationFromHumanActiveIfExpired(tenantA, fresh, new Date())).toBe(
      false,
    );
    expect(await statusOf(fresh)).toBe('HUMAN_ACTIVE');
  });

  it('timestamp null (linha antiga) → false: NUNCA expira sozinha', async () => {
    const contact = await prisma.contact.findFirstOrThrow({ where: { tenantId: tenantA } });
    const noTimestamp = await prisma.conversation.create({
      data: {
        tenantId: tenantA,
        contactId: contact.id,
        status: 'HUMAN_ACTIVE',
        lastHumanMessageAt: null,
      },
    });
    expect(await resumeConversationFromHumanActiveIfExpired(tenantA, noTimestamp.id, null)).toBe(
      false,
    );
    expect(await statusOf(noTimestamp.id)).toBe('HUMAN_ACTIVE');
  });

  it('corrida: timestamp antigo na mão do caller, resposta humana NOVA no banco → 0 linhas, false', async () => {
    // Simula o humano respondendo ENTRE a leitura (conversation.lastHumanMessageAt
    // antigo) e o write: o where exige lastHumanMessageAt <= cutoff e o
    // timestamp novo no banco não casa — o contador dos 60 min reiniciou.
    const stale = new Date(Date.now() - 61 * 60 * 1000);
    expect(await resumeConversationFromHumanActiveIfExpired(tenantA, fresh, stale)).toBe(false);
    expect(await statusOf(fresh)).toBe('HUMAN_ACTIVE');
  });
});
