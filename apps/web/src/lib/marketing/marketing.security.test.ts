/**
 * Isolamento multi-tenant do Marketing Autônomo (security, nov/2026):
 * banco REAL. Prova que NENHUM caminho novo vaza entre empresas:
 * planejador, aprovações, campanhas planejadas, segmentos, análise de
 * campanha e recomendações — tudo escopado por tenant.
 *
 * Projeto `security` do Vitest (globalSetup exige Postgres).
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
  listSegments,
  recomputeSegment,
  rejectPlan,
} from '@/lib/marketing/plan-core';
import { analyzeCampaignResults } from '@/lib/marketing/optimization';
import { evaluateSegment } from '@/lib/marketing/criteria';

const providerMock = vi.hoisted(() => ({
  chatCompletion: vi.fn(),
}));
// plan-core importa campaigns-server que carrega 'server-only' (padrão
// dos testes fora do Next).
vi.mock('server-only', () => ({}));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'deepseek',
}));
vi.mock('@/lib/whatsapp/campaign-queue', () => ({
  scheduleCampaignJob: vi.fn(async () => true),
  enqueueCampaignNow: vi.fn(async () => true),
  removeCampaignJob: vi.fn(async () => undefined),
  removeStaleCampaignJob: vi.fn(async () => undefined),
}));

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
let starterPlanId = '';
let tenantAId = '';
let tenantBId = '';
let userBId = '';
let planAId = '';
let plannedAId = '';
let segmentAId = '';
let campaignAId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;

  for (const [suffix, isA] of [
    ['a', true],
    ['b', false],
  ] as const) {
    const tenant = await prisma.tenant.create({
      data: {
        slug: `mktsec-${suffix}-${runId}`,
        name: `Empresa ${suffix.toUpperCase()}`,
        planId: starterPlanId,
      },
    });
    tenantIds.push(tenant.id);
    if (isA) tenantAId = tenant.id;
    else tenantBId = tenant.id;
    const user = await prisma.user.create({
      data: { email: `mktsec-${suffix}-${runId}@teste.com`, name: `Dono ${suffix.toUpperCase()}` },
    });
    await prisma.userTenant.create({
      data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' },
    });
    if (!isA) userBId = user.id;
    await prisma.subscription.create({
      data: { tenantId: tenant.id, status: 'ACTIVE', planId: starterPlanId },
    });
    await prisma.service.create({
      data: { tenantId: tenant.id, name: `Serviço ${suffix.toUpperCase()}`, kind: 'SERVICE' },
    });
    const contact = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: `Contato ${suffix.toUpperCase()}`,
        phone: `5511900003${suffix === 'a' ? '001' : '002'}`,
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
        body: 'quero saber mais',
        createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      },
    });
  }

  // Plano + campanha planejada + segmento + campanha REAL do tenant A.
  providerMock.chatCompletion.mockResolvedValue({
    content: JSON.stringify({
      shouldPlan: true,
      reason: 'teste',
      campaigns: [
        {
          title: 'Campanha privada A',
          objective: 'privado',
          strategy: 'privado',
          audienceRules: [{ kind: 'stage', stage: 'RECOVERABLE' }],
          offerServiceId: null,
          message: 'Mensagem privada do tenant A com mais de vinte caracteres.',
          offsetDays: 3,
          preferredPeriod: 'morning',
        },
      ],
    }),
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  });
  const proposal = await proposeCampaignPlan(tenantAId);
  if (proposal.ok) planAId = proposal.planId;
  const planned = await prisma.plannedCampaign.findFirst({ where: { planId: planAId } });
  plannedAId = planned?.id ?? '';
  segmentAId = planned?.segmentId ?? '';
  campaignAId = await prisma.campaign
    .create({
      data: { tenantId: tenantAId, channel: 'WHATSAPP', content: 'x', status: 'SCHEDULED' },
    })
    .then((campaign) => campaign.id);
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('isolamento do marketing autônomo', () => {
  it('aprovar/rejeitar plano de outro tenant não encontra nada', async () => {
    expect((await approvePlan(tenantBId, planAId, userBId)).ok).toBe(false);
    expect((await rejectPlan(tenantBId, planAId, userBId)).ok).toBe(false);
    const plan = await prisma.campaignPlan.findUniqueOrThrow({ where: { id: planAId } });
    expect(plan.status).toBe('PROPOSED'); // intacto
  });

  it('aprovar/cancelar campanha planejada de outro tenant é no-op', async () => {
    const result = await approvePlannedCampaign(tenantBId, plannedAId, userBId);
    expect(result.ok).toBe(false);
    expect((await cancelPlannedCampaign(tenantBId, plannedAId, userBId)).ok).toBe(false);
    const planned = await prisma.plannedCampaign.findUniqueOrThrow({ where: { id: plannedAId } });
    expect(planned.status).toBe('DRAFT');
  });

  it('recalcular/listar segmentos só enxerga o próprio tenant', async () => {
    await expect(recomputeSegment(tenantBId, segmentAId)).rejects.toThrow(
      'Segmento não encontrado.',
    );
    const segmentsB = await listSegments(tenantBId);
    expect(segmentsB.some((segment) => segment.id === segmentAId)).toBe(false);
  });

  it('avaliação de segmento e análise de campanha não vazam', async () => {
    const ids = await evaluateSegment(tenantBId, {
      version: 1,
      rules: [{ kind: 'stage', stage: 'RECOVERABLE' }],
    });
    const contactsA = await prisma.contact.findMany({
      where: { tenantId: tenantAId },
      select: { id: true },
    });
    const leaked = contactsA.some((contact) => ids.includes(contact.id));
    expect(leaked).toBe(false);

    expect(await analyzeCampaignResults(tenantBId, campaignAId)).toBeNull();
  });

  it('planos listados são sempre do próprio tenant', async () => {
    const plansB = await listPlans(tenantBId);
    expect(plansB.some((plan) => plan.id === planAId)).toBe(false);
    const plansA = await listPlans(tenantAId);
    expect(plansA.some((plan) => plan.id === planAId)).toBe(true);
  });

  it('planejador do tenant B não enxerga dados do tenant A (conhecimento escopado)', async () => {
    providerMock.chatCompletion.mockClear();
    providerMock.chatCompletion.mockResolvedValue({
      content: JSON.stringify({ shouldPlan: false, reason: 'sem oportunidades', campaigns: [] }),
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    });
    const result = await proposeCampaignPlan(tenantBId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    // O payload enviado ao LLM (segundo argumento) não contém nada do A.
    const userMessage = providerMock.chatCompletion.mock.calls[0]?.[0]?.messages?.[1]?.content as
      string | undefined;
    expect(userMessage).toBeDefined();
    expect(userMessage).not.toContain('Contato A');
    expect(userMessage).not.toContain('privada');
  });
});
