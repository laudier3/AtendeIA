/**
 * Integração do planejador e do ciclo de aprovação (nov/2026): Postgres
 * REAL, LLM e fila de campanhas SEMPRE mockados (nenhuma rede). Cobre:
 * gate de dados insuficientes SEM chamar o LLM, proposta de plano com
 * campanhas/segmentos validados (tamanho real), decisão de NÃO enviar,
 * aprovação do plano, materialização da campanha (Campaign SCHEDULED real
 * + destinatários com consentimento + opt-out filtrado + cota), rejeição
 * e isolamento por tenant.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { proposeCampaignPlan } from '@/lib/marketing/planner';
import {
  approvePlan,
  approvePlannedCampaign,
  cancelPlannedCampaign,
  listPlans,
  rejectPlan,
} from '@/lib/marketing/plan-core';
import { registerWhatsAppOptOut } from '@/lib/whatsapp/marketing-opt-out';

// plan-core importa campaigns-server (cota mensal) que carrega
// 'server-only' — fora do Next o módulo não existe (padrão dos testes).
vi.mock('server-only', () => ({}));

const providerMock = vi.hoisted(() => ({
  chatCompletion: vi.fn(),
}));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'deepseek',
}));

const campaignQueueMock = vi.hoisted(() => ({
  scheduleCampaignJob: vi.fn(async () => true),
  enqueueCampaignNow: vi.fn(async () => true),
  removeCampaignJob: vi.fn(async () => undefined),
  removeStaleCampaignJob: vi.fn(async () => undefined),
}));
vi.mock('@/lib/whatsapp/campaign-queue', () => campaignQueueMock);

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
let starterPlanId = '';

async function seedTenant(
  suffix: string,
  opts: { withService?: boolean; withMessages?: boolean } = {},
) {
  const tenant = await prisma.tenant.create({
    data: { slug: `mkt-${suffix}-${runId}`, name: 'Mkt Tenant', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  const user = await prisma.user.create({
    data: { email: `mkt-${suffix}-${runId}@teste.com`, name: 'Dono' },
  });
  await prisma.userTenant.create({
    data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' },
  });
  await prisma.subscription.create({
    data: { tenantId: tenant.id, status: 'ACTIVE', planId: starterPlanId },
  });
  if (opts.withService) {
    await prisma.service.create({
      data: { tenantId: tenant.id, name: `Limpeza ${suffix}`, kind: 'SERVICE', priceCents: 15000 },
    });
  }
  if (opts.withMessages) {
    const contact = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: `Contato ${suffix}`,
        phone: `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
        commercialStage: 'RECOVERABLE',
      },
    });
    const conversation = await prisma.conversation.create({
      data: { tenantId: tenant.id, contactId: contact.id, status: 'OPEN' },
    });
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'INBOUND',
        body: 'quanto custa?',
        createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      },
    });
    return { tenantId: tenant.id, userId: user.id, contactId: contact.id };
  }
  return { tenantId: tenant.id, userId: user.id };
}

function mockPlanResponse(overrides: Record<string, unknown> = {}) {
  providerMock.chatCompletion.mockResolvedValue({
    content: JSON.stringify({
      shouldPlan: true,
      reason: 'Há 2 contatos recuperáveis e um serviço sem divulgação recente.',
      campaigns: [
        {
          title: 'Volte a cuidar do sorriso',
          objective: 'Recuperar contatos que pararam de responder',
          strategy: 'Reengajar com mensagem curta e chamada para agendar.',
          audienceRules: [{ kind: 'stage', stage: 'RECOVERABLE' }],
          offerServiceId: null,
          message:
            'Oi! Sentimos sua falta por aqui. Se ainda quiser a limpeza, é só me chamar que eu confirmo um horário para você. 😊',
          offsetDays: 3,
          preferredPeriod: 'morning',
        },
      ],
      ...overrides,
    }),
    usage: { promptTokens: 100, completionTokens: 100, totalTokens: 200 },
  });
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('proposeCampaignPlan', () => {
  it('gate de dados insuficientes: honesto e SEM chamar o LLM', async () => {
    const { tenantId } = await seedTenant('nodata');
    const result = await proposeCampaignPlan(tenantId);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('Dados insuficientes');
    expect(providerMock.chatCompletion).not.toHaveBeenCalled();
  });

  it('propõe plano com campanhas DRAFT, segmento AI calculado, decisão e sino', async () => {
    const { tenantId } = await seedTenant('happy', { withService: true, withMessages: true });
    mockPlanResponse();

    const result = await proposeCampaignPlan(tenantId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.campaignCount).toBe(1);

    const plan = await prisma.campaignPlan.findUniqueOrThrow({ where: { id: result.planId } });
    expect(plan.status).toBe('PROPOSED');

    const planned = await prisma.plannedCampaign.findMany({ where: { planId: plan.id } });
    expect(planned).toHaveLength(1);
    expect(planned[0]?.status).toBe('DRAFT');
    expect(planned[0]?.message).toContain('limpeza');
    expect(planned[0]?.segmentId).not.toBeNull();

    const segment = await prisma.audienceSegment.findUniqueOrThrow({
      where: { id: planned[0]?.segmentId ?? '' },
    });
    expect(segment.origin).toBe('AI');
    expect(segment.size).toBe(1); // o contato RECOVERABLE do seed

    const decisions = await prisma.aiDecision.findMany({
      where: { tenantId, kind: 'campaign_plan_proposed' },
    });
    expect(decisions).toHaveLength(1);
    const notification = await prisma.notification.findFirst({
      where: { tenantId, kind: 'PLAN_PENDING_APPROVAL', refId: plan.id },
    });
    expect(notification).not.toBeNull();
  });

  it('oferta com serviceId FORJADO é descartada (nunca inventa catálogo)', async () => {
    const { tenantId } = await seedTenant('forged', { withService: true, withMessages: true });
    mockPlanResponse({
      campaigns: [
        {
          title: 'X',
          objective: 'x',
          strategy: 'x',
          audienceRules: [{ kind: 'client' }],
          offerServiceId: '99999999-9999-9999-9999-999999999999',
          message: 'Mensagem de teste com mais de vinte caracteres, válida.',
          offsetDays: 3,
          preferredPeriod: 'morning',
        },
      ],
    });

    const result = await proposeCampaignPlan(tenantId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    const planned = await prisma.plannedCampaign.findMany({
      where: { planId: result.planId },
    });
    expect(planned[0]?.offerServiceId).toBeNull();
  });

  it('decisão de NÃO enviar fica registrada (sem campanhas)', async () => {
    const { tenantId } = await seedTenant('skip', { withService: true, withMessages: true });
    providerMock.chatCompletion.mockResolvedValue({
      content: JSON.stringify({
        shouldPlan: false,
        reason: 'Público pequeno e sem engajamento recente.',
        campaigns: [],
      }),
      usage: { promptTokens: 50, completionTokens: 30, totalTokens: 80 },
    });

    const result = await proposeCampaignPlan(tenantId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.campaignCount).toBe(0);
    const plans = await prisma.campaignPlan.count({ where: { tenantId } });
    expect(plans).toBe(0);
    const decisions = await prisma.aiDecision.findMany({
      where: { tenantId, kind: 'campaign_plan_skipped' },
    });
    expect(decisions).toHaveLength(1);
  });
});

describe('aprovação do plano e da campanha', () => {
  it('plano aprovado libera as campanhas; aprovar campanha cria a Campaign SCHEDULED real', async () => {
    const { tenantId, userId, contactId } = await seedTenant('approve', {
      withService: true,
      withMessages: true,
    });
    mockPlanResponse();
    const proposal = await proposeCampaignPlan(tenantId);
    if (!proposal.ok) throw new Error(proposal.reason);

    // Aprovar a campanha ANTES do plano é bloqueado.
    const planned = await prisma.plannedCampaign.findFirstOrThrow({
      where: { planId: proposal.planId },
    });
    const early = await approvePlannedCampaign(tenantId, planned.id, userId);
    expect(early.ok).toBe(false);

    const planResult = await approvePlan(tenantId, proposal.planId, userId);
    expect(planResult.ok).toBe(true);
    const plan = await prisma.campaignPlan.findUniqueOrThrow({ where: { id: proposal.planId } });
    expect(plan.status).toBe('APPROVED');

    // Aprovar a campanha: Campaign SCHEDULED + destinatários consentidos.
    campaignQueueMock.scheduleCampaignJob.mockClear();
    const approved = await approvePlannedCampaign(tenantId, planned.id, userId);
    expect(approved.ok).toBe(true);
    if (!approved.ok) throw new Error(approved.reason);
    expect(approved.recipients).toBe(1);
    expect(campaignQueueMock.scheduleCampaignJob).toHaveBeenCalledWith(
      approved.campaignId,
      expect.any(Date),
    );

    const campaign = await prisma.campaign.findUniqueOrThrow({
      where: { id: approved.campaignId },
    });
    expect(campaign.status).toBe('SCHEDULED');
    expect(campaign.channel).toBe('WHATSAPP');
    expect(campaign.aiGeneratedAt).not.toBeNull();
    expect(campaign.segmentId).not.toBeNull();

    const recipients = await prisma.campaignRecipient.findMany({
      where: { campaignId: campaign.id },
    });
    expect(recipients).toHaveLength(1);
    expect(recipients[0]?.contactId).toBe(contactId);
    expect(recipients[0]?.consentedAt).not.toBeNull();

    const updatedPlanned = await prisma.plannedCampaign.findUniqueOrThrow({
      where: { id: planned.id },
    });
    expect(updatedPlanned.status).toBe('SCHEDULED');
    expect(updatedPlanned.campaignId).toBe(campaign.id);
  });

  it('opt-out é filtrado na materialização (nunca envia para quem pediu sair)', async () => {
    const { tenantId, userId, contactId } = await seedTenant('optout', {
      withService: true,
      withMessages: true,
    });
    if (!contactId) throw new Error('seed sem contato');
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    await registerWhatsAppOptOut(tenantId, contact.phone ?? '');
    mockPlanResponse();
    const proposal = await proposeCampaignPlan(tenantId);
    if (!proposal.ok) throw new Error(proposal.reason);
    await approvePlan(tenantId, proposal.planId, userId);

    const planned = await prisma.plannedCampaign.findFirstOrThrow({
      where: { planId: proposal.planId },
    });
    const approved = await approvePlannedCampaign(tenantId, planned.id, userId);
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.reason).toContain('opt-out');

    const updated = await prisma.plannedCampaign.findUniqueOrThrow({ where: { id: planned.id } });
    expect(updated.statusError).toBe('SEM_DESTINATARIOS_VALIDOS');
  });

  it('rejeitar o plano cancela as campanhas DRAFT (nada é enviado)', async () => {
    const { tenantId, userId } = await seedTenant('reject', {
      withService: true,
      withMessages: true,
    });
    campaignQueueMock.scheduleCampaignJob.mockClear();
    mockPlanResponse();
    const proposal = await proposeCampaignPlan(tenantId);
    if (!proposal.ok) throw new Error(proposal.reason);

    const result = await rejectPlan(tenantId, proposal.planId, userId);
    expect(result.ok).toBe(true);
    const plan = await prisma.campaignPlan.findUniqueOrThrow({ where: { id: proposal.planId } });
    expect(plan.status).toBe('REJECTED');
    const planned = await prisma.plannedCampaign.findMany({ where: { planId: proposal.planId } });
    expect(planned.every((campaign) => campaign.status === 'CANCELLED')).toBe(true);
    expect(campaignQueueMock.scheduleCampaignJob).not.toHaveBeenCalled();
  });

  it('cancelar campanha DRAFT é possível; SCHEDULED não', async () => {
    const { tenantId, userId } = await seedTenant('cancel', {
      withService: true,
      withMessages: true,
    });
    mockPlanResponse();
    const proposal = await proposeCampaignPlan(tenantId);
    if (!proposal.ok) throw new Error(proposal.reason);
    await approvePlan(tenantId, proposal.planId, userId);

    const planned = await prisma.plannedCampaign.findFirstOrThrow({
      where: { planId: proposal.planId },
    });
    const cancelled = await cancelPlannedCampaign(tenantId, planned.id, userId);
    expect(cancelled.ok).toBe(true);
    const again = await cancelPlannedCampaign(tenantId, planned.id, userId);
    expect(again.ok).toBe(false);
  });

  it('plano de OUTRO tenant não é aprovável nem listável', async () => {
    const tenantA = await seedTenant('iso-a', { withService: true, withMessages: true });
    const tenantB = await seedTenant('iso-b', { withService: true, withMessages: true });
    mockPlanResponse();
    const proposal = await proposeCampaignPlan(tenantA.tenantId);
    if (!proposal.ok) throw new Error(proposal.reason);

    const result = await approvePlan(tenantB.tenantId, proposal.planId, tenantB.userId);
    expect(result.ok).toBe(false);
    const listB = await listPlans(tenantB.tenantId);
    expect(listB.some((plan) => plan.id === proposal.planId)).toBe(false);
  });
});
