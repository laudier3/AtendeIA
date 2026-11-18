/**
 * Integração da autonomia (Fase 5): Postgres REAL, LLM e filas SEMPRE
 * mockados. Cobre os gates do canAutoExecute (desabilitada/kill switch/
 * nível/horário/teto diário) e a auto-execução de VERDADE: sweep comercial
 * auto-aprovando follow-up só em AUTONOMOUS, plano SEMI agendando dentro
 * da janela permitida e o teto diário deixando o resto pendente.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { canAutoExecute, getEffectiveAutonomy } from '@/lib/autonomy/autonomy';
import { sweepProposals } from '@/lib/commercial/sweep';
import { approvePlan } from '@/lib/marketing/plan-core';

const providerMock = vi.hoisted(() => ({
  chatCompletion: vi.fn(),
}));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'deepseek',
}));
vi.mock('@/lib/commercial/follow-up-queue', () => ({
  enqueueFollowUpNow: vi.fn(async () => true),
  removeStaleFollowUpJob: vi.fn(async () => undefined),
}));
vi.mock('@/lib/whatsapp/campaign-queue', () => ({
  scheduleCampaignJob: vi.fn(async () => true),
  enqueueCampaignNow: vi.fn(async () => true),
  removeCampaignJob: vi.fn(async () => undefined),
  removeStaleCampaignJob: vi.fn(async () => undefined),
}));
vi.mock('server-only', () => ({}));

const runId = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Segunda-feira 10h BRT (dentro da janela padrão 8–20).
const NOW_MONDAY_10_BRT = new Date('2026-11-16T13:00:00Z');
const tenantIds: string[] = [];
let starterPlanId = '';

async function seedTenant(suffix: string) {
  const tenant = await prisma.tenant.create({
    data: { slug: `aut-${suffix}-${runId}`, name: 'Autonomia', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  await prisma.subscription.create({
    data: { tenantId: tenant.id, status: 'ACTIVE', planId: starterPlanId },
  });
  return tenant.id;
}

async function setAutonomy(
  tenantId: string,
  input: {
    level?: 'ASSISTED' | 'SEMI' | 'AUTONOMOUS';
    enabled?: boolean;
    maxMessagesPerDay?: number;
    killSwitchAt?: Date;
  },
) {
  await prisma.autonomySettings.upsert({
    where: { tenantId },
    create: { tenantId, ...input },
    update: input,
  });
}

/** Contato com 2 mensagens antigas (parado há >24h) em etapa de oportunidade. */
async function seedOpportunity(tenantId: string, suffix: string) {
  const contact = await prisma.contact.create({
    data: {
      tenantId,
      name: `Oportunidade ${suffix}`,
      phone: `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
      commercialStage: 'RECOVERABLE',
    },
  });
  const conversation = await prisma.conversation.create({
    data: { tenantId, contactId: contact.id, status: 'OPEN' },
  });
  await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'INBOUND',
      body: 'quero um orçamento',
      createdAt: new Date(NOW_MONDAY_10_BRT.getTime() - 25 * HOUR),
    },
  });
  await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'INBOUND',
      body: 'quanto custa?',
      createdAt: new Date(NOW_MONDAY_10_BRT.getTime() - 26 * HOUR),
    },
  });
  return contact.id;
}

function mockDraft() {
  providerMock.chatCompletion.mockResolvedValue({
    content: JSON.stringify({ strategy: 'retomar orçamento', message: 'Oi! Vamos marcar?' }),
    usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
  });
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('canAutoExecute', () => {
  it('default: desabilitada (opt-in obrigatório — nada executa sozinho)', async () => {
    const tenantId = await seedTenant('default');
    const result = await canAutoExecute(tenantId, { level: 'SEMI', now: NOW_MONDAY_10_BRT });
    expect(result.ok).toBe(false);
  });

  it('habilitada + nível certo + horário permitido → ok', async () => {
    const tenantId = await seedTenant('ok');
    await setAutonomy(tenantId, { level: 'AUTONOMOUS', enabled: true });
    const result = await canAutoExecute(tenantId, { level: 'AUTONOMOUS', now: NOW_MONDAY_10_BRT });
    expect(result.ok).toBe(true);
  });

  it('nível insuficiente bloqueia (SEMI não executa AUTONOMOUS)', async () => {
    const tenantId = await seedTenant('level');
    await setAutonomy(tenantId, { level: 'SEMI', enabled: true });
    const result = await canAutoExecute(tenantId, { level: 'AUTONOMOUS', now: NOW_MONDAY_10_BRT });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('SEMI');
  });

  it('fora do horário permitido bloqueia (domingo à noite)', async () => {
    const tenantId = await seedTenant('hours');
    await setAutonomy(tenantId, { level: 'AUTONOMOUS', enabled: true });
    const sundayNight = new Date('2026-11-22T23:00:00Z'); // dom 20h BRT
    const result = await canAutoExecute(tenantId, { level: 'AUTONOMOUS', now: sundayNight });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('fora do horário permitido');
  });

  it('kill switch bloqueia mesmo com tudo habilitado', async () => {
    const tenantId = await seedTenant('kill');
    await setAutonomy(tenantId, {
      level: 'AUTONOMOUS',
      enabled: true,
      killSwitchAt: new Date(),
    });
    const result = await canAutoExecute(tenantId, { level: 'AUTONOMOUS', now: NOW_MONDAY_10_BRT });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('interrompida');
  });

  it('teto diário: mensagens automáticas já enviadas hoje bloqueiam', async () => {
    const tenantId = await seedTenant('budget');
    await setAutonomy(tenantId, { level: 'AUTONOMOUS', enabled: true, maxMessagesPerDay: 1 });
    const contactId = await seedOpportunity(tenantId, 'budget');
    await prisma.followUp.create({
      data: {
        tenantId,
        contactId,
        strategy: 'x',
        message: 'x',
        status: 'SENT',
        sentAt: NOW_MONDAY_10_BRT,
      },
    });

    const result = await canAutoExecute(tenantId, { level: 'AUTONOMOUS', now: NOW_MONDAY_10_BRT });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('teto diário');
  });

  it('configuração é por tenant (B não herda a autonomia de A)', async () => {
    const tenantA = await seedTenant('iso-a');
    const tenantB = await seedTenant('iso-b');
    await setAutonomy(tenantA, { level: 'AUTONOMOUS', enabled: true });
    const effectiveB = await getEffectiveAutonomy(tenantB);
    expect(effectiveB.level).toBe('ASSISTED');
    expect(effectiveB.enabled).toBe(false);
  });
});

describe('auto-execução real', () => {
  it('AUTONOMOUS: o sweep propõe E auto-aprova o follow-up (decisão do motor)', async () => {
    const tenantId = await seedTenant('auto-follow');
    await setAutonomy(tenantId, { level: 'AUTONOMOUS', enabled: true });
    await seedOpportunity(tenantId, 'c1');
    mockDraft();

    const proposed = await sweepProposals([tenantId]);
    expect(proposed).toBe(1);

    const followUp = await prisma.followUp.findFirst({ where: { tenantId } });
    expect(followUp?.status).toBe('APPROVED');
    const decision = await prisma.aiDecision.findFirst({
      where: { tenantId, kind: 'follow_up_proposed' },
    });
    expect(decision?.status).toBe('APPROVED');
    expect(decision?.actor).toBe('autonomy');
  });

  it('ASSISTED: o sweep propõe mas NÃO aprova (fica DRAFT para o dono)', async () => {
    const tenantId = await seedTenant('assisted');
    await seedOpportunity(tenantId, 'c2');
    mockDraft();

    const proposed = await sweepProposals([tenantId]);
    expect(proposed).toBe(1);
    const followUp = await prisma.followUp.findFirst({ where: { tenantId } });
    expect(followUp?.status).toBe('DRAFT');
  });

  it('SEMI: aprovar o plano agenda as campanhas DENTRO da janela permitida', async () => {
    const tenantId = await seedTenant('semi-plan');
    await setAutonomy(tenantId, { level: 'SEMI', enabled: true });
    await seedOpportunity(tenantId, 'c3');

    // Monta o plano direto (o planner é coberto pela suíte de marketing).
    const plan = await prisma.campaignPlan.create({
      data: {
        tenantId,
        title: 'Plano',
        objective: 'x',
        strategy: 'x',
        summary: 'x',
        periodStart: new Date(),
        periodEnd: new Date(),
      },
    });
    const segment = await prisma.audienceSegment.create({
      data: {
        tenantId,
        name: 'Recuperáveis',
        criteria: {
          version: 1,
          rules: [{ kind: 'stage', stage: 'RECOVERABLE' }],
        } as unknown as object,
        origin: 'AI',
      },
    });
    await prisma.plannedCampaign.create({
      data: {
        tenantId,
        planId: plan.id,
        title: 'Volte!',
        objective: 'recuperar',
        strategy: 'reengajar',
        message: 'Oi! Sentimos sua falta. Quer agendar de novo?',
        segmentId: segment.id,
        proposedFor: NOW_MONDAY_10_BRT,
      },
    });

    const result = await approvePlan(tenantId, plan.id, null, { autoSchedule: true });
    expect(result.ok).toBe(true);
    expect(result.scheduled).toBe(1);

    const campaign = await prisma.campaign.findFirst({ where: { tenantId } });
    expect(campaign?.status).toBe('SCHEDULED');
    expect(campaign?.aiGeneratedAt).not.toBeNull();
    // A data/hora ficou dentro da janela permitida (seg-sex 8h–20h BRT).
    const scheduled = campaign?.scheduledAt ?? new Date(0);
    const hourUtc = scheduled.getUTCHours();
    expect(hourUtc).toBeGreaterThanOrEqual(11); // 8h BRT = 11h UTC
    expect(hourUtc).toBeLessThanOrEqual(23); // 20h BRT = 23h UTC
  });

  it('teto diário no auto-agendamento: o que não cabe fica DRAFT com TETO_DIARIO', async () => {
    const tenantId = await seedTenant('semi-budget');
    await setAutonomy(tenantId, { level: 'SEMI', enabled: true, maxMessagesPerDay: 1 });
    await seedOpportunity(tenantId, 'c4');

    // Uma mensagem automática já saiu HOJE (relógio real — o contador de
    // teto diário usa o dia corrente, não a data injetada do cenário).
    const contact = await prisma.contact.findFirst({ where: { tenantId } });
    await prisma.followUp.create({
      data: {
        tenantId,
        contactId: contact?.id ?? '',
        strategy: 'x',
        message: 'x',
        status: 'SENT',
        sentAt: new Date(),
      },
    });

    const plan = await prisma.campaignPlan.create({
      data: {
        tenantId,
        title: 'Plano',
        objective: 'x',
        strategy: 'x',
        summary: 'x',
        periodStart: new Date(),
        periodEnd: new Date(),
      },
    });
    const segment = await prisma.audienceSegment.create({
      data: {
        tenantId,
        name: 'S',
        criteria: {
          version: 1,
          rules: [{ kind: 'stage', stage: 'RECOVERABLE' }],
        } as unknown as object,
      },
    });
    const planned = await prisma.plannedCampaign.create({
      data: {
        tenantId,
        planId: plan.id,
        title: 'X',
        objective: 'x',
        strategy: 'x',
        message: 'Mensagem válida de teste com mais de vinte caracteres.',
        segmentId: segment.id,
        proposedFor: NOW_MONDAY_10_BRT,
      },
    });

    const result = await approvePlan(tenantId, plan.id, null, { autoSchedule: true });
    expect(result.ok).toBe(true);
    expect(result.scheduled).toBe(0);
    const updated = await prisma.plannedCampaign.findUniqueOrThrow({ where: { id: planned.id } });
    expect(updated.status).toBe('DRAFT');
    expect(updated.statusError).toBe('TETO_DIARIO');
  });
});
