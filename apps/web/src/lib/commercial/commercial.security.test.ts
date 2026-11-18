/**
 * Isolamento multi-tenant da Inteligência Comercial (security, nov/2026):
 * banco REAL. Prova que NENHUM caminho novo vaza entre empresas:
 * qualificação de contato alheio lança, aprovação/rejeição/retry de
 * follow-up alheio não encontram nada, listas/KPIs/timeline só enxergam o
 * próprio tenant e a transição de etapa exige posse.
 *
 * Projeto `security` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { qualifyContact, getLatestQualification } from '@/lib/commercial/qualification';
import {
  approveFollowUp,
  cancelFollowUp,
  listContactFollowUps,
  listTenantFollowUps,
  rejectFollowUp,
  retryFollowUp,
} from '@/lib/commercial/follow-up-core';
import { getCommercialStats, getContactTimeline } from '@/lib/commercial/stats';
import { transitionContactStage } from '@/lib/commercial/stages';

vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => ({ name: 'deepseek', chatCompletion: vi.fn() }),
  resolveAiProvider: () => 'deepseek',
}));
vi.mock('@/lib/commercial/follow-up-queue', () => ({
  enqueueFollowUpNow: vi.fn(async () => true),
  removeStaleFollowUpJob: vi.fn(async () => undefined),
}));

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
let starterPlanId = '';
let tenantAId = '';
let tenantBId = '';
let contactAId = '';
let userBId = '';
let followUpAId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;

  const tenantA = await prisma.tenant.create({
    data: { slug: `sec-a-${runId}`, name: 'Empresa A', planId: starterPlanId },
  });
  const tenantB = await prisma.tenant.create({
    data: { slug: `sec-b-${runId}`, name: 'Empresa B', planId: starterPlanId },
  });
  tenantIds.push(tenantA.id, tenantB.id);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;

  const userA = await prisma.user.create({
    data: { email: `sec-a-${runId}@teste.com`, name: 'Dono A' },
  });
  const userB = await prisma.user.create({
    data: { email: `sec-b-${runId}@teste.com`, name: 'Dono B' },
  });
  await prisma.userTenant.create({
    data: { userId: userA.id, tenantId: tenantA.id, role: 'OWNER' },
  });
  await prisma.userTenant.create({
    data: { userId: userB.id, tenantId: tenantB.id, role: 'OWNER' },
  });
  userBId = userB.id;

  const contactA = await prisma.contact.create({
    data: { tenantId: tenantA.id, name: 'Contato A', phone: '5511900000100' },
  });
  await prisma.contact.create({
    data: { tenantId: tenantB.id, name: 'Contato B', phone: '5511900000101' },
  });
  contactAId = contactA.id;

  // Follow-up DRAFT do tenant A (alvo dos ataques de aprovação cruzada).
  const followUpA = await prisma.followUp.create({
    data: {
      tenantId: tenantA.id,
      contactId: contactA.id,
      strategy: 'privado',
      message: 'mensagem privada do tenant A',
      status: 'DRAFT',
    },
  });
  followUpAId = followUpA.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('isolamento da inteligência comercial', () => {
  it('qualificar contato de outro tenant lança (nunca qualifica alheio)', async () => {
    await expect(qualifyContact(tenantBId, contactAId)).rejects.toThrow('Contato não encontrado.');
    const leaked = await prisma.contactQualification.findFirst({
      where: { tenantId: tenantAId, contactId: contactAId },
    });
    expect(leaked).toBeNull();
  });

  it('aprovar follow-up de outro tenant não encontra nada', async () => {
    const result = await approveFollowUp(tenantBId, followUpAId, userBId);
    expect(result.ok).toBe(false);
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpAId } });
    expect(followUp.status).toBe('DRAFT'); // intacto
  });

  it('rejeitar/cancelar/retry de follow-up alheio são no-ops honestos', async () => {
    expect((await rejectFollowUp(tenantBId, followUpAId, userBId)).ok).toBe(false);
    expect((await cancelFollowUp(tenantBId, followUpAId, userBId)).ok).toBe(false);
    expect((await retryFollowUp(tenantBId, followUpAId, userBId)).ok).toBe(false);
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpAId } });
    expect(followUp.status).toBe('DRAFT');
  });

  it('listas de follow-up e qualificação são escopadas por tenant', async () => {
    const tenantAList = await listTenantFollowUps(tenantAId);
    expect(tenantAList.every((followUp) => followUp.id !== followUpAId)).toBe(false);
    const tenantBList = await listTenantFollowUps(tenantBId);
    expect(tenantBList.some((followUp) => followUp.id === followUpAId)).toBe(false);

    const tenantAContact = await listContactFollowUps(tenantAId, contactAId);
    expect(tenantAContact.length).toBe(1);
    // O MESMO id de contato não resolve nada no tenant B (posse revalidada).
    const tenantBContact = await listContactFollowUps(tenantBId, contactAId);
    expect(tenantBContact.length).toBe(0);
  });

  it('KPIs e timeline só contam dados do próprio tenant', async () => {
    const statsA = await getCommercialStats(tenantAId);
    expect(statsA.totalContacts).toBe(1);
    expect(statsA.inFollowUp).toBe(1);
    const statsB = await getCommercialStats(tenantBId);
    expect(statsB.totalContacts).toBe(1);
    expect(statsB.inFollowUp).toBe(0);

    const timelineA = await getContactTimeline(tenantAId, contactAId);
    expect(timelineA.some((item) => item.kind === 'followup')).toBe(true);
    const timelineB = await getContactTimeline(tenantBId, contactAId);
    expect(timelineB.some((item) => item.kind === 'followup')).toBe(false);
  });

  it('transição de etapa exige posse do contato', async () => {
    await expect(
      transitionContactStage({
        tenantId: tenantBId,
        contactId: contactAId,
        toStage: 'LOST',
        reason: 'ataque',
      }),
    ).rejects.toThrow('Contato não encontrado.');
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactAId } });
    expect(contact.commercialStage).toBe('NEW');
  });

  it('última qualificação também é escopada (id de A não resolve em B)', async () => {
    const result = await getLatestQualification(tenantBId, contactAId);
    expect(result).toBeNull();
  });
});
