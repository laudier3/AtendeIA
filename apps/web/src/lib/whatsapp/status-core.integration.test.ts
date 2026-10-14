/**
 * Status de entrega (Fase 6): banco REAL (Postgres do compose), sem
 * rede. Cobre o avanço monotônico por externalId/wamid — só OUTBOUND
 * do MESMO tenant, deliveredAt/readAt em unix segundos, idempotência
 * de replay (0) e nunca-rebaixo (read → delivered conta 0).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { applyMessageDeliveryStatuses } from '@/lib/whatsapp/status-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

let tenantA = '';
let tenantB = '';
let messageOutbound = '';
let messageInbound = '';
let messageOtherTenant = '';
let messageOtherStatus = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const a = await prisma.tenant.create({
    data: { slug: `status-a-${runId}`, name: 'Status A', planId: starter.id },
  });
  tenantA = a.id;
  tenantIds.push(a.id);

  const b = await prisma.tenant.create({
    data: { slug: `status-b-${runId}`, name: 'Status B', planId: starter.id },
  });
  tenantB = b.id;
  tenantIds.push(b.id);

  const contact = await prisma.contact.create({
    data: { tenantId: tenantA, name: 'Cliente Status', phone: '5511900000002', type: 'LEAD' },
  });
  const conversation = await prisma.conversation.create({
    data: { tenantId: tenantA, contactId: contact.id, status: 'OPEN' },
  });
  const otherConversation = await prisma.conversation.create({
    data: { tenantId: tenantB, contactId: contact.id, status: 'OPEN' },
  });

  const [outbound, inbound, otherTenant, otherStatus] = await Promise.all([
    prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'OUTBOUND',
        body: 'Olá! Como posso ajudar?',
        externalId: `wamid_${runId}_out`,
      },
    }),
    prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'INBOUND',
        body: 'Quero um orçamento',
        // Mesmo formato de wamid de um status — statuses de mensagens
        // INBOUND (ou de outros números do app) nunca encostam nelas.
        externalId: `wamid_${runId}_in`,
      },
    }),
    prisma.message.create({
      data: {
        conversationId: otherConversation.id,
        direction: 'OUTBOUND',
        body: 'Mensagem de outro tenant',
        externalId: `wamid_${runId}_other`,
      },
    }),
    prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'OUTBOUND',
        body: 'Mensagem para failed',
        externalId: `wamid_${runId}_failed`,
      },
    }),
  ]);
  messageOutbound = outbound.id;
  messageInbound = inbound.id;
  messageOtherTenant = otherTenant.id;
  messageOtherStatus = otherStatus.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

async function statusOf(messageId: string) {
  const row = await prisma.message.findUniqueOrThrow({
    where: { id: messageId },
    select: { deliveryStatus: true, deliveredAt: true, readAt: true },
  });
  return row;
}

describe('applyMessageDeliveryStatuses', () => {
  it('delivered avança OUTBOUND, marca deliveredAt e retorna 1', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_out`, status: 'delivered', timestamp: 1700000100 },
    ]);
    expect(applied).toBe(1);

    const row = await statusOf(messageOutbound);
    expect(row.deliveryStatus).toBe('DELIVERED');
    expect(row.deliveredAt?.getTime()).toBe(1700000100 * 1000);
    expect(row.readAt).toBeNull();
  });

  it('read avança de DELIVERED, marca readAt e preserva deliveredAt', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_out`, status: 'read', timestamp: 1700000110 },
    ]);
    expect(applied).toBe(1);

    const row = await statusOf(messageOutbound);
    expect(row.deliveryStatus).toBe('READ');
    expect(row.readAt?.getTime()).toBe(1700000110 * 1000);
    expect(row.deliveredAt?.getTime()).toBe(1700000100 * 1000);
  });

  it('replay do read é idempotente: retorna 0 e não muda nada', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_out`, status: 'read', timestamp: 1700000120 },
    ]);
    expect(applied).toBe(0);
    expect((await statusOf(messageOutbound)).readAt?.getTime()).toBe(1700000110 * 1000);
  });

  it('nunca rebaixa: delivered atrasado após read conta 0', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_out`, status: 'delivered', timestamp: 1700000090 },
    ]);
    expect(applied).toBe(0);
    expect((await statusOf(messageOutbound)).deliveryStatus).toBe('READ');
  });

  it('ignora mensagens INBOUND com wamid válido', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_in`, status: 'read', timestamp: 1700000100 },
    ]);
    expect(applied).toBe(0);
    expect((await statusOf(messageInbound)).deliveryStatus).toBeNull();
  });

  it('isola por tenant: status do tenant A nunca encosta na mensagem do B', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_other`, status: 'delivered', timestamp: 1700000100 },
    ]);
    expect(applied).toBe(0);
    expect((await statusOf(messageOtherTenant)).deliveryStatus).toBeNull();
  });

  it('failed aplica sobre SENT (sem confirmação) e é terminal', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_failed`, status: 'failed', timestamp: 1700000100 },
    ]);
    expect(applied).toBe(1);
    expect((await statusOf(messageOtherStatus)).deliveryStatus).toBe('FAILED');

    // Nada sai de FAILED — nem um delivered posterior.
    const after = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_failed`, status: 'delivered', timestamp: 1700000110 },
    ]);
    expect(after).toBe(0);
    expect((await statusOf(messageOtherStatus)).deliveryStatus).toBe('FAILED');
  });

  it('wamid desconhecido conta 0 (replay de outro número/app)', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: `wamid_${runId}_unknown`, status: 'delivered', timestamp: 1700000100 },
    ]);
    expect(applied).toBe(0);
  });
});

describe('failed da Meta rebaixa o destinatário da campanha (auditoria de entrega real)', () => {
  const wamid = `wamid_${runId}_camp_deliv`;
  const wamidOrphan = `wamid_${runId}_camp_orphan`;

  let recipientId = '';

  beforeAll(async () => {
    const contact = await prisma.contact.create({
      data: { tenantId: tenantA, name: 'Cliente Campanha', phone: '5511900000004', type: 'LEAD' },
    });
    const conversation = await prisma.conversation.create({
      data: { tenantId: tenantA, contactId: contact.id, status: 'OPEN' },
    });
    const campaign = await prisma.campaign.create({
      data: { tenantId: tenantA, channel: 'WHATSAPP', status: 'SENT', content: 'Oferta' },
    });
    // Destinatário SENT com a âncora gravada no envio (messageId = wamid).
    const recipient = await prisma.campaignRecipient.create({
      data: {
        campaignId: campaign.id,
        phone: contact.phone,
        consentedAt: new Date(),
        status: 'SENT',
        messageId: wamid,
      },
    });
    recipientId = recipient.id;
    // A mensagem OUTBOUND do feed com o MESMO wamid (âncora do webhook).
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'OUTBOUND',
        body: 'Oferta da campanha',
        externalId: wamid,
      },
    });
  });

  it('failed → destinatário SENT vira FAILED ENTREGA_FALHOU no relatório', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: wamid, status: 'failed', timestamp: 1700000100 },
    ]);
    expect(applied).toBe(1);

    const recipient = await prisma.campaignRecipient.findUniqueOrThrow({
      where: { id: recipientId },
      select: { status: true, error: true },
    });
    expect(recipient).toMatchObject({ status: 'FAILED', error: 'ENTREGA_FALHOU' });
  });

  it('monotônico: delivered posterior não "revive" o destinatário rebaixado', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: wamid, status: 'delivered', timestamp: 1700000110 },
    ]);
    expect(applied).toBe(0); // FAILED é terminal

    const recipient = await prisma.campaignRecipient.findUniqueOrThrow({
      where: { id: recipientId },
      select: { status: true, error: true },
    });
    expect(recipient).toMatchObject({ status: 'FAILED', error: 'ENTREGA_FALHOU' });
  });

  it('failed de wamid sem destinatário de campanha não encosta em ninguém', async () => {
    const applied = await applyMessageDeliveryStatuses(tenantA, [
      { messageId: wamidOrphan, status: 'failed', timestamp: 1700000100 },
    ]);
    expect(applied).toBe(0);

    const recipient = await prisma.campaignRecipient.findUniqueOrThrow({
      where: { id: recipientId },
      select: { status: true },
    });
    expect(recipient.status).toBe('FAILED'); // permanece como estava
  });
});
