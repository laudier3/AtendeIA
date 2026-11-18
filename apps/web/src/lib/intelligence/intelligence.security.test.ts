/**
 * Isolamento multi-tenant da Central de Inteligência (security, Fase 6):
 * banco REAL. O feed, as pendências e o resumo NUNCA vazam entre
 * empresas — decisões do tenant A são invisíveis para o tenant B.
 *
 * Projeto `security` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  getIntelligenceFeed,
  getIntelligenceSummary,
  getPendingApprovals,
} from '@/lib/intelligence/feed';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
let starterPlanId = '';
let tenantAId = '';
let tenantBId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;

  for (const suffix of ['a', 'b']) {
    const tenant = await prisma.tenant.create({
      data: {
        slug: `intel-${suffix}-${runId}`,
        name: `Intel ${suffix.toUpperCase()}`,
        planId: starterPlanId,
      },
    });
    tenantIds.push(tenant.id);
    if (suffix === 'a') tenantAId = tenant.id;
    else tenantBId = tenant.id;
  }

  // Decisões + pendências SÓ do tenant A.
  await prisma.aiDecision.create({
    data: {
      tenantId: tenantAId,
      agent: 'COMMERCIAL',
      kind: 'follow_up_proposed',
      summary: 'Decisão privada do tenant A',
      status: 'PROPOSED',
    },
  });
  await prisma.aiDecision.create({
    data: {
      tenantId: tenantAId,
      agent: 'MARKETING',
      kind: 'campaign_plan_proposed',
      summary: 'Plano privado do tenant A',
      status: 'EXECUTED',
      actor: 'autonomy',
    },
  });
  const contactA = await prisma.contact.create({
    data: { tenantId: tenantAId, name: 'C A', phone: '5511900005001' },
  });
  await prisma.followUp.create({
    data: {
      tenantId: tenantAId,
      contactId: contactA.id,
      strategy: 'x',
      message: 'x',
      status: 'DRAFT',
    },
  });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('isolamento da central de inteligência', () => {
  it('o feed do tenant B não contém decisões do A', async () => {
    const feedB = await getIntelligenceFeed(tenantBId);
    expect(feedB).toHaveLength(0);
    const feedA = await getIntelligenceFeed(tenantAId);
    expect(feedA.some((item) => item.summary.includes('privada'))).toBe(true);
  });

  it('pendências do A não aparecem no B', async () => {
    const pendingB = await getPendingApprovals(tenantBId);
    expect(pendingB.followUps).toBe(0);
    expect(pendingB.plans).toBe(0);
    const pendingA = await getPendingApprovals(tenantAId);
    expect(pendingA.followUps).toBe(1);
  });

  it('resumo do B conta só o que é do B', async () => {
    const summaryB = await getIntelligenceSummary(tenantBId);
    expect(summaryB.decisionsLast7d).toBe(0);
    expect(summaryB.pendingFollowUps).toBe(0);
    const summaryA = await getIntelligenceSummary(tenantAId);
    expect(summaryA.decisionsLast7d).toBe(2);
  });
});
