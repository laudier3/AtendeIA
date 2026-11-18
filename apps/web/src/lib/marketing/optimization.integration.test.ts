/**
 * Integração da análise pós-campanha (nov/2026): Postgres REAL. Cobre os
 * indicadores reais (enviadas/entregues/falhas/descadastros), respostas
 * em até 24h, atribuição CONSERVADORA (agendamento/pagamento vinculado ao
 * contato até 7 dias após o envio) e o gate de recomendação sem dados.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  analyzeCampaignResults,
  generateCampaignRecommendations,
} from '@/lib/marketing/optimization';

const providerMock = vi.hoisted(() => ({
  chatCompletion: vi.fn(),
}));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'deepseek',
}));

const runId = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const tenantIds: string[] = [];
let starterPlanId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

async function seedCampaignWithOutcomes(suffix: string) {
  const tenant = await prisma.tenant.create({
    data: { slug: `opt-${suffix}-${runId}`, name: 'Otimização', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  const tenantId = tenant.id;

  // C1: recebeu, entregue, RESPONDEU, agendou e pagou (atribuição cheia).
  const c1 = await prisma.contact.create({
    data: {
      tenantId,
      name: 'C1',
      phone: `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
    },
  });
  // C2: recebeu, entregue, sem resposta.
  const c2 = await prisma.contact.create({
    data: {
      tenantId,
      name: 'C2',
      phone: `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
    },
  });
  // C3: opt-out nativo.
  const c3 = await prisma.contact.create({
    data: {
      tenantId,
      name: 'C3',
      phone: `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
    },
  });

  const sentAt = new Date(Date.now() - 2 * DAY);
  const campaign = await prisma.campaign.create({
    data: {
      tenantId,
      channel: 'WHATSAPP',
      content: 'Promoção de teste.',
      status: 'SENT',
      sentAt,
      scheduledAt: new Date(sentAt.getTime() - DAY),
    },
  });
  const conversation = await prisma.conversation.create({
    data: { tenantId, contactId: c1.id, status: 'OPEN' },
  });

  await prisma.campaignRecipient.createMany({
    data: [
      {
        campaignId: campaign.id,
        contactId: c1.id,
        phone: '5511900002001',
        consentedAt: sentAt,
        status: 'SENT',
        sentAt,
        messageId: `wamid.${runId}.${suffix}.c1`,
      },
      {
        campaignId: campaign.id,
        contactId: c2.id,
        phone: '5511900002002',
        consentedAt: sentAt,
        status: 'SENT',
        sentAt,
        messageId: `wamid.${runId}.${suffix}.c2`,
      },
      {
        campaignId: campaign.id,
        contactId: c3.id,
        phone: '5511900002003',
        consentedAt: sentAt,
        status: 'OPTED_OUT',
      },
      {
        campaignId: campaign.id,
        phone: '5511900002004',
        consentedAt: sentAt,
        status: 'FAILED',
        error: 'FORA_DA_JANELA_24H',
      },
    ],
  });

  // Entrega real via âncora de mensagem (webhook teria gravado isso).
  await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'OUTBOUND',
      body: 'Promoção de teste.',
      externalId: `wamid.${runId}.${suffix}.c1`,
      deliveryStatus: 'DELIVERED',
      createdAt: sentAt,
    },
  });
  await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'OUTBOUND',
      body: 'Promoção de teste.',
      externalId: `wamid.${runId}.${suffix}.c2`,
      deliveryStatus: 'READ',
      createdAt: sentAt,
    },
  });

  // Resposta de C1 em 3h (dentro da janela de 24h).
  await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'INBOUND',
      body: 'quero agendar!',
      createdAt: new Date(sentAt.getTime() + 3 * HOUR),
    },
  });

  // Atribuição conservadora: agendamento + pagamento de C1 em 2 dias.
  const service = await prisma.service.create({
    data: { tenantId, name: 'Serviço', kind: 'SERVICE', priceCents: 10000 },
  });
  await prisma.appointment.create({
    data: {
      tenantId,
      contactId: c1.id,
      serviceId: service.id,
      date: '2026-11-25',
      startMinutes: 600,
      status: 'CONFIRMED',
      origin: 'PANEL',
      createdAt: new Date(sentAt.getTime() + 2 * DAY),
    },
  });
  await prisma.payment.create({
    data: {
      tenantId,
      contactId: c1.id,
      amountCents: 10000,
      status: 'PAID',
      paidAt: new Date(sentAt.getTime() + 2 * DAY),
    },
  });

  return { tenantId, campaignId: campaign.id, conversationId: conversation.id };
}

describe('analyzeCampaignResults', () => {
  it('indicadores reais + atribuição conservadora completa', async () => {
    const { tenantId, campaignId } = await seedCampaignWithOutcomes('a');

    const analysis = await analyzeCampaignResults(tenantId, campaignId);
    expect(analysis).not.toBeNull();
    if (!analysis) return;

    expect(analysis.recipients.total).toBe(4);
    expect(analysis.recipients.sent).toBe(2);
    expect(analysis.recipients.failed).toBe(1);
    expect(analysis.recipients.optedOut).toBe(1);
    expect(analysis.recipients.delivered).toBe(1);
    expect(analysis.recipients.read).toBe(1);
    expect(analysis.replies24h).toBe(1);
    expect(analysis.optOuts).toBe(1);
    expect(analysis.attributedAppointments).toBe(1);
    expect(analysis.attributedSales).toBe(1);
    expect(analysis.attributedRevenueCents).toBe(10000);
  });

  it('campanha de outro tenant retorna null (anti-IDOR)', async () => {
    const a = await seedCampaignWithOutcomes('b');
    const b = await seedCampaignWithOutcomes('c');
    expect(await analyzeCampaignResults(b.tenantId, a.campaignId)).toBeNull();
  });
});

describe('generateCampaignRecommendations', () => {
  it('sem envios não chama o LLM (sem dados para analisar)', async () => {
    const tenant = await prisma.tenant.create({
      data: { slug: `opt-empty-${runId}`, name: 'Vazio', planId: starterPlanId },
    });
    tenantIds.push(tenant.id);
    const campaign = await prisma.campaign.create({
      data: { tenantId: tenant.id, channel: 'WHATSAPP', content: 'x', status: 'SCHEDULED' },
    });

    const result = await generateCampaignRecommendations(tenant.id, campaign.id);
    expect(result).toBeNull();
    expect(providerMock.chatCompletion).not.toHaveBeenCalled();
  });

  it('com resultados, devolve recomendações do LLM (parse defensivo)', async () => {
    const { tenantId, campaignId } = await seedCampaignWithOutcomes('d');
    providerMock.chatCompletion.mockResolvedValue({
      content: JSON.stringify({
        recommendations: ['Segmente a mensagem por interesse para aumentar respostas.'],
        nextSteps: ['Aprovar template na Meta para alcançar contatos fora da janela de 24h.'],
      }),
      usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
    });

    const result = await generateCampaignRecommendations(tenantId, campaignId);
    expect(result).not.toBeNull();
    expect(result?.recommendations).toHaveLength(1);
    expect(result?.nextSteps).toHaveLength(1);
  });
});
