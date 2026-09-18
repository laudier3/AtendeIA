/**
 * Edição/apagamento de mensagens + isolamento entre tenants — banco REAL
 * (projeto `security` do Vitest, globalSetup exige Postgres). Prova
 * (spec §10–§14, §19):
 *   - editar resposta da IA funciona e marca editedAt, com preview da
 *     conversa recalculado quando a mensagem é a mais recente;
 *   - mensagem INBOUND não é editável/apagável; corpo vazio é barrado;
 *   - apagar é SOFT (deletedAt/deletedById, corpo preservado p/ auditoria);
 *   - TENANT A jamais alcança mensagem do TENANT B (not-found em tudo);
 *   - o contexto da IA filtra mensagens apagadas (histórico lido ao vivo).
 * Sem rede, sem mocks — as libs são puras de framework.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { previewFromBody } from '@/lib/whatsapp/inbound-core';
import { getRecentConversationMessages } from '@/lib/whatsapp/conversation-core';
import { deleteMessageSoft, editMessageBody } from '@/lib/whatsapp/message-actions';

const runId = randomUUID().slice(0, 8);

let tenantAId = '';
let tenantBId = '';
let userAId = '';
let userBId = '';
let conversationAId = '';
let conversationBId = '';

let inboundAId = '';
let latestAId = '';
let earlierAId = '';

const tenantIds: string[] = [];
const userIds: string[] = [];

async function createMessage(
  conversationId: string,
  direction: 'INBOUND' | 'OUTBOUND',
  body: string,
  createdAt: Date,
): Promise<string> {
  const message = await prisma.message.create({
    data: { conversationId, direction, body, createdAt },
  });
  return message.id;
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const tenantA = await prisma.tenant.create({
    data: { slug: `msga-${runId}`, name: 'Tenant A', planId: starter.id },
  });
  const tenantB = await prisma.tenant.create({
    data: { slug: `msgb-${runId}`, name: 'Tenant B', planId: starter.id },
  });
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;
  tenantIds.push(tenantA.id, tenantB.id);

  const userA = await prisma.user.create({
    data: { email: `msga-${runId}@exemplo.com`, name: 'Operador A' },
  });
  const userB = await prisma.user.create({
    data: { email: `msgb-${runId}@exemplo.com`, name: 'Operador B' },
  });
  userAId = userA.id;
  userBId = userB.id;
  userIds.push(userA.id, userB.id);

  await prisma.userTenant.createMany({
    data: [
      { userId: userA.id, tenantId: tenantA.id, role: 'OWNER' },
      { userId: userB.id, tenantId: tenantB.id, role: 'OWNER' },
    ],
  });

  const contactA = await prisma.contact.create({
    data: { tenantId: tenantA.id, phone: `5511${runId.slice(0, 4)}0001`, name: 'Cliente A' },
  });
  const contactB = await prisma.contact.create({
    data: { tenantId: tenantB.id, phone: `5511${runId.slice(0, 4)}0002`, name: 'Cliente B' },
  });

  const conversationA = await prisma.conversation.create({
    data: { tenantId: tenantA.id, contactId: contactA.id },
  });
  const conversationB = await prisma.conversation.create({
    data: { tenantId: tenantB.id, contactId: contactB.id },
  });
  conversationAId = conversationA.id;
  conversationBId = conversationB.id;

  const now = Date.now();
  earlierAId = await createMessage(
    conversationAId,
    'OUTBOUND',
    'Primeira resposta da IA',
    new Date(now - 4_000),
  );
  inboundAId = await createMessage(conversationAId, 'INBOUND', 'Oi!', new Date(now - 2_000));
  latestAId = await createMessage(
    conversationAId,
    'OUTBOUND',
    'Segunda resposta da IA',
    new Date(now),
  );
  await createMessage(conversationBId, 'OUTBOUND', 'Resposta do tenant B', new Date(now - 1_000));
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }); // cascade tudo
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

describe('editMessageBody', () => {
  it('edita resposta da IA e marca editedAt', async () => {
    const result = await editMessageBody(tenantAId, userAId, latestAId, 'Texto corrigido');
    expect(result).toEqual({ ok: true, conversationId: conversationAId });

    const row = await prisma.message.findUniqueOrThrow({ where: { id: latestAId } });
    expect(row.body).toBe('Texto corrigido');
    expect(row.editedAt).not.toBeNull();
    expect(row.deletedAt).toBeNull();
  });

  it('recalcula o preview da conversa quando a mais recente é editada', async () => {
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversationAId },
    });
    expect(conversation.lastMessagePreview).toBe(previewFromBody('Texto corrigido'));
  });

  it('não recalcula o preview ao editar mensagem que não é a mais recente', async () => {
    const result = await editMessageBody(tenantAId, userAId, earlierAId, 'Resposta antiga editada');
    expect(result.ok).toBe(true);
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversationAId },
    });
    expect(conversation.lastMessagePreview).toBe(previewFromBody('Texto corrigido'));
  });

  it('barra corpo vazio (validação real, não só o client)', async () => {
    const result = await editMessageBody(tenantAId, userAId, earlierAId, '   ');
    expect(result).toMatchObject({ ok: false, reason: 'invalid-body' });
  });

  it('mensagem INBOUND não é editável (o que o cliente enviou é fato)', async () => {
    const result = await editMessageBody(tenantAId, userAId, inboundAId, 'reescrevendo o cliente');
    expect(result).toMatchObject({ ok: false, reason: 'inbound' });
    const row = await prisma.message.findUniqueOrThrow({ where: { id: inboundAId } });
    expect(row.body).toBe('Oi!');
  });

  it('TENANT B não alcança mensagem do TENANT A (not-found)', async () => {
    const result = await editMessageBody(tenantBId, userBId, latestAId, 'hacked');
    expect(result).toMatchObject({ ok: false, reason: 'not-found' });
    const row = await prisma.message.findUniqueOrThrow({ where: { id: latestAId } });
    expect(row.body).toBe('Texto corrigido'); // intacta
  });
});

describe('deleteMessageSoft', () => {
  it('apaga SOFT: deletedAt/deletedById marcados e corpo preservado (auditoria)', async () => {
    const result = await deleteMessageSoft(tenantAId, userAId, earlierAId);
    expect(result).toEqual({ ok: true, conversationId: conversationAId });

    const row = await prisma.message.findUniqueOrThrow({ where: { id: earlierAId } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.deletedById).toBe(userAId);
    expect(row.body).toBe('Resposta antiga editada'); // não zera: trilha de auditoria
  });

  it('apagar a mais recente recalcula o preview para a mensagem anterior', async () => {
    const result = await deleteMessageSoft(tenantAId, userAId, latestAId);
    expect(result.ok).toBe(true);
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversationAId },
    });
    // anterior não apagada é a INBOUND "Oi!"
    expect(conversation.lastMessagePreview).toBe(previewFromBody('Oi!'));
  });

  it('mensagem já apagada → deleted (sem repetir)', async () => {
    const result = await deleteMessageSoft(tenantAId, userAId, earlierAId);
    expect(result).toMatchObject({ ok: false, reason: 'deleted' });
  });

  it('mensagem apagada não é editável', async () => {
    const result = await editMessageBody(tenantAId, userAId, earlierAId, 'ressuscitando');
    expect(result).toMatchObject({ ok: false, reason: 'deleted' });
  });

  it('TENANT A não apaga mensagem do TENANT B e vice-versa', async () => {
    const messageB = await prisma.message.findFirstOrThrow({
      where: { conversationId: conversationBId },
    });

    const fromA = await deleteMessageSoft(tenantAId, userAId, messageB.id);
    expect(fromA).toMatchObject({ ok: false, reason: 'not-found' });

    const fromB = await deleteMessageSoft(tenantBId, userBId, inboundAId);
    expect(fromB).toMatchObject({ ok: false, reason: 'not-found' });

    const row = await prisma.message.findUniqueOrThrow({ where: { id: messageB.id } });
    expect(row.deletedAt).toBeNull(); // intacta
  });
});

describe('contexto da IA', () => {
  it('o histórico lido ao vivo filtra mensagens apagadas', async () => {
    const history = await getRecentConversationMessages(conversationAId, 10);
    const bodies = history.map((item) => item.body);
    expect(bodies).toContain('Oi!'); // INBOUND viva
    expect(bodies).not.toContain('Resposta antiga editada'); // soft deleted
    expect(bodies).not.toContain('Texto corrigido'); // soft deleted
  });
});
