/**
 * Integração do sweep comercial (nov/2026): Postgres REAL, LLM e fila
 * SEMPRE mockados. Cobre: re-enfileiramento de APPROVED com janela
 * reaberta (e skip quando ainda fechada), expiração de rascunhos,
 * propostas limitadas por tenant/dia e qualificação diária por tenant
 * (regras para todos + IA para os recentes). A composição completa
 * (runCommercialSweep) varre todos os tenants — aqui as peças são
 * provadas isoladamente para não tocar dados de outros tenants do banco.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { sweepFollowUps, sweepProposals, runTenantQualification } from '@/lib/commercial/sweep';
import { expireStaleFollowUpDrafts } from '@/lib/commercial/follow-up-core';
import { registerWhatsAppOptOut } from '@/lib/whatsapp/marketing-opt-out';

const providerMock = vi.hoisted(() => ({
  chatCompletion: vi.fn(),
}));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'deepseek',
}));

const queueMock = vi.hoisted(() => ({
  enqueueFollowUpNow: vi.fn(async () => true),
  removeStaleFollowUpJob: vi.fn(async () => undefined),
}));
vi.mock('@/lib/commercial/follow-up-queue', () => queueMock);

const runId = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const tenantIds: string[] = [];
let starterPlanId = '';

async function seedTenant(suffix: string) {
  const tenant = await prisma.tenant.create({
    data: { slug: `sweep-${suffix}-${runId}`, name: 'Sweep Tenant', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  await prisma.subscription.create({
    data: { tenantId: tenant.id, status: 'ACTIVE', planId: starterPlanId },
  });
  return tenant.id;
}

async function seedContact(
  tenantId: string,
  suffix: string,
  opts: { stage?: string; inboundAgeMs?: number; phone?: string; bodies?: string[] } = {},
) {
  const contact = await prisma.contact.create({
    data: {
      tenantId,
      name: `Contato ${suffix}`,
      phone: opts.phone ?? `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
      ...(opts.stage ? { commercialStage: opts.stage as never } : {}),
    },
  });
  const conversation = await prisma.conversation.create({
    data: { tenantId, contactId: contact.id, status: 'OPEN' },
  });
  // Mínimo de 2 mensagens: o motor de proposta/qualificação por IA exige
  // histórico suficiente (nunca analisa conversa de 1 mensagem).
  const bodies = opts.bodies ?? ['quero um orçamento, por favor', 'quanto custa?'];
  for (const [index, body] of bodies.entries()) {
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'INBOUND',
        body,
        createdAt: new Date(Date.now() - (opts.inboundAgeMs ?? HOUR) - index * 1000),
      },
    });
  }
  return { contactId: contact.id, conversationId: conversation.id };
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('sweepFollowUps', () => {
  it('expira rascunhos sem decisão há mais de 7 dias', async () => {
    const tenantId = await seedTenant('expire');
    const { contactId } = await seedContact(tenantId, 'c1');
    const decision = await prisma.aiDecision.create({
      data: { tenantId, agent: 'COMMERCIAL', kind: 'follow_up_proposed', summary: 'x' },
    });
    const followUp = await prisma.followUp.create({
      data: {
        tenantId,
        contactId,
        strategy: 'x',
        message: 'x',
        status: 'DRAFT',
        decisionId: decision.id,
        createdAt: new Date(Date.now() - 8 * DAY),
      },
    });

    const expired = await expireStaleFollowUpDrafts();
    expect(expired).toBeGreaterThanOrEqual(1);

    const updated = await prisma.followUp.findUniqueOrThrow({ where: { id: followUp.id } });
    expect(updated.status).toBe('CANCELLED');
    const updatedDecision = await prisma.aiDecision.findUniqueOrThrow({
      where: { id: decision.id },
    });
    expect(updatedDecision.status).toBe('EXPIRED');
  });

  it('re-enfileira APPROVED com janela reaberta; mantém esperando fora da janela', async () => {
    const tenantId = await seedTenant('reenqueue');
    // Janela fechada (inbound 25h) → continua esperando.
    const { contactId: closedId } = await seedContact(tenantId, 'c2', {
      inboundAgeMs: 25 * HOUR,
      stage: 'INTERESTED',
    });
    // Janela aberta (inbound 2h) → re-enfileira.
    const { contactId: openId } = await seedContact(tenantId, 'c3', { inboundAgeMs: 2 * HOUR });

    await prisma.followUp.createMany({
      data: [
        {
          tenantId,
          contactId: closedId,
          strategy: 'x',
          message: 'x',
          status: 'APPROVED',
          statusError: 'FORA_DA_JANELA_24H',
        },
        { tenantId, contactId: openId, strategy: 'x', message: 'x', status: 'APPROVED' },
      ],
    });

    queueMock.enqueueFollowUpNow.mockClear();
    const result = await sweepFollowUps();
    expect(result.reenqueued).toBe(1);
    expect(queueMock.enqueueFollowUpNow).toHaveBeenCalledTimes(1);

    const openFollowUp = await prisma.followUp.findFirst({
      where: { tenantId, contactId: openId },
    });
    expect(queueMock.enqueueFollowUpNow).toHaveBeenCalledWith(openFollowUp?.id);
  });
});

describe('sweepProposals', () => {
  it('propõe follow-up para oportunidade com conversa parada há >24h (1 rodada/dia)', async () => {
    const tenantId = await seedTenant('propose');
    const { contactId } = await seedContact(tenantId, 'c4', {
      stage: 'INTERESTED',
      inboundAgeMs: 25 * HOUR,
    });
    providerMock.chatCompletion.mockResolvedValue({
      content: JSON.stringify({ strategy: 'retomar orçamento', message: 'Oi! Vamos marcar?' }),
      usage: { promptTokens: 10, completionTokens: 10 },
    });

    const proposed = await sweepProposals([tenantId]);
    expect(proposed).toBe(1);
    const followUp = await prisma.followUp.findFirst({ where: { tenantId, contactId } });
    expect(followUp?.status).toBe('DRAFT');
    expect(followUp?.origin).toBe('AI');

    // Segunda rodada no MESMO dia: decisão das últimas 24h bloqueia.
    const second = await sweepProposals([tenantId]);
    expect(second).toBe(0);
  });

  it('NÃO propõe para conversa recente (<24h) nem para contato com opt-out', async () => {
    const tenantId = await seedTenant('skip');
    await seedContact(tenantId, 'c5', { stage: 'INTERESTED', inboundAgeMs: 2 * HOUR });
    const { contactId: optedOutId } = await seedContact(tenantId, 'c6', {
      stage: 'RECOVERABLE',
      inboundAgeMs: 25 * HOUR,
    });
    const optedOut = await prisma.contact.findUniqueOrThrow({ where: { id: optedOutId } });
    await registerWhatsAppOptOut(tenantId, optedOut.phone ?? '');

    providerMock.chatCompletion.mockClear();
    providerMock.chatCompletion.mockResolvedValue({
      content: JSON.stringify({ strategy: 'x', message: 'x' }),
      usage: { promptTokens: 1, completionTokens: 1 },
    });

    const proposed = await sweepProposals([tenantId]);
    expect(proposed).toBe(0);
    expect(providerMock.chatCompletion).not.toHaveBeenCalled();
  });
});

describe('runTenantQualification', () => {
  it('regras para todos os contatos elegíveis e IA só para os mais recentes', async () => {
    const tenantId = await seedTenant('qualify');
    // 3 contatos com mensagens; nenhum qualificado ainda.
    await seedContact(tenantId, 'q1', { inboundAgeMs: 1 * HOUR });
    await seedContact(tenantId, 'q2', { inboundAgeMs: 2 * HOUR });
    await seedContact(tenantId, 'q3', { inboundAgeMs: 3 * HOUR });
    providerMock.chatCompletion.mockResolvedValue({
      content: JSON.stringify({
        temperature: 'WARM',
        score: 60,
        probability: 0.4,
        signals: { intent: '', need: '', interests: [], objections: [], urgency: 'media' },
        evidence: [],
        justification: 'interesse inicial sem urgência.',
      }),
      usage: { promptTokens: 5, completionTokens: 5 },
    });

    const result = await runTenantQualification(tenantId, new Date());
    expect(result.rules + result.ai).toBe(3);
    expect(result.ai).toBe(3); // top-8 inclui todos (só 3 contatos)

    const qualifications = await prisma.contactQualification.count({ where: { tenantId } });
    expect(qualifications).toBe(3);

    // Segunda rodada no mesmo dia: já qualificados nas últimas 24h → nada.
    const second = await runTenantQualification(tenantId, new Date());
    expect(second.rules + second.ai).toBe(0);
  });
});
