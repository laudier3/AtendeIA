/**
 * Integração do ciclo de follow-up (nov/2026): Postgres REAL, LLM e fila
 * SEMPRE mockados (nenhuma rede). Cobre: proposta DRAFT + decisão +
 * notificação deduplicada, limites (ativo/intervalo/rascunhos/opt-out),
 * aprovação com gates honestos (sem conexão, fora da janela de 24h),
 * rejeição, retry e fechamento do ciclo quando o cliente responde.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  approveFollowUp,
  cancelFollowUp,
  proposeFollowUp,
  recordFollowUpReply,
  rejectFollowUp,
  retryFollowUp,
} from '@/lib/commercial/follow-up-core';
import { isWhatsAppOptedOut, registerWhatsAppOptOut } from '@/lib/whatsapp/marketing-opt-out';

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
const tenantIds: string[] = [];
let starterPlanId = '';

async function seedTenant(suffix: string, opts: { withConnection?: boolean } = {}) {
  const tenant = await prisma.tenant.create({
    data: { slug: `followup-${suffix}-${runId}`, name: 'FollowUp Tenant', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  const user = await prisma.user.create({
    data: { email: `followup-${suffix}-${runId}@teste.com`, name: 'Dono' },
  });
  await prisma.userTenant.create({
    data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' },
  });
  await prisma.subscription.create({
    data: { tenantId: tenant.id, status: 'ACTIVE', planId: starterPlanId },
  });
  if (opts.withConnection) {
    await prisma.whatsAppConnection.create({
      data: {
        tenantId: tenant.id,
        phoneNumberId: `pn-${suffix}-${runId}`,
        businessAccountId: `waba-${suffix}-${runId}`,
        accessTokenEncrypted: 'bm90LWEtcmVhbC10b2tlbi1idXQtdmFsaWQ=',
        verifyTokenHash: 'hash',
        status: 'ACTIVE',
        phone: `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
      },
    });
  }
  return { tenantId: tenant.id, userId: user.id };
}

/** Contato com conversa: mensagens com idade controlada (janela 24h). */
async function seedContact(
  tenantId: string,
  suffix: string,
  opts: { ageMs?: number; bodies?: string[]; stage?: string } = {},
) {
  const contact = await prisma.contact.create({
    data: {
      tenantId,
      name: `Contato ${suffix}`,
      phone: `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
      ...(opts.stage ? { commercialStage: opts.stage as never } : {}),
    },
  });
  const conversation = await prisma.conversation.create({
    data: { tenantId, contactId: contact.id, status: 'OPEN' },
  });
  const bodies = opts.bodies ?? ['quanto custa a limpeza?', 'vou pensar e te aviso'];
  const ageMs = opts.ageMs ?? 60_000;
  for (const [index, body] of bodies.entries()) {
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'INBOUND',
        body,
        createdAt: new Date(Date.now() - ageMs - index * 1000),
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

function mockDraft(
  strategy = 'retomar o assunto do orçamento',
  message = 'Oi! Vi que você perguntou sobre a limpeza. Quer que eu confirme um horário para você?',
) {
  providerMock.chatCompletion.mockResolvedValue({
    content: JSON.stringify({ strategy, message }),
    usage: { promptTokens: 50, completionTokens: 40 },
  });
}

describe('proposeFollowUp', () => {
  it('cria DRAFT + decisão PROPOSED + notificação deduplicada no sino', async () => {
    const { tenantId } = await seedTenant('propose');
    const { contactId } = await seedContact(tenantId, 'c1');
    mockDraft();

    const result = await proposeFollowUp(tenantId, contactId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);

    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: result.followUpId } });
    expect(followUp.status).toBe('DRAFT');
    expect(followUp.origin).toBe('AI');
    expect(followUp.decisionId).not.toBeNull();

    const decision = await prisma.aiDecision.findUniqueOrThrow({
      where: { id: followUp.decisionId ?? '' },
    });
    expect(decision.status).toBe('PROPOSED');
    expect(decision.agent).toBe('COMMERCIAL');
    expect(decision.summary).toBe('retomar o assunto do orçamento');

    const notifications = await prisma.notification.findMany({
      where: { tenantId, kind: 'FOLLOWUP_PENDING_APPROVAL', refId: followUp.id },
    });
    expect(notifications).toHaveLength(1);
  });

  it('bloqueia segunda proposta com follow-up ativo no mesmo contato', async () => {
    const { tenantId } = await seedTenant('dup');
    const { contactId } = await seedContact(tenantId, 'c2');
    mockDraft();
    const first = await proposeFollowUp(tenantId, contactId);
    expect(first.ok).toBe(true);

    const second = await proposeFollowUp(tenantId, contactId);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toContain('acompanhamento ativo');
  });

  it('bloqueia contato com opt-out de marketing (nunca insistir)', async () => {
    const { tenantId } = await seedTenant('optout');
    const { contactId } = await seedContact(tenantId, 'c3');
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    await registerWhatsAppOptOut(tenantId, contact.phone ?? '');

    const result = await proposeFollowUp(tenantId, contactId);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('não receber mensagens');
  });

  it('exige histórico mínimo de conversa', async () => {
    const { tenantId } = await seedTenant('nomsg');
    const { contactId } = await seedContact(tenantId, 'c4', { bodies: ['oi'] });

    const result = await proposeFollowUp(tenantId, contactId);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('não conversou o suficiente');
  });

  it('falha da IA é honesta (sem rascunho pela metade)', async () => {
    const { tenantId } = await seedTenant('aifail');
    const { contactId } = await seedContact(tenantId, 'c5');
    providerMock.chatCompletion.mockRejectedValue(new Error('429'));

    const result = await proposeFollowUp(tenantId, contactId);
    expect(result.ok).toBe(false);
    const count = await prisma.followUp.count({ where: { tenantId } });
    expect(count).toBe(0);
  });
});

describe('approveFollowUp', () => {
  it('sem conexão ativa: aprovado aguardando com código SEM_CONEXAO_ATIVA', async () => {
    const { tenantId, userId } = await seedTenant('noconn');
    const { contactId } = await seedContact(tenantId, 'c6');
    mockDraft();
    const proposal = await proposeFollowUp(tenantId, contactId);
    if (!proposal.ok) throw new Error(proposal.reason);

    const result = await approveFollowUp(tenantId, proposal.followUpId, userId);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.waiting).toBe('SEM_CONEXAO_ATIVA');

    const followUp = await prisma.followUp.findUniqueOrThrow({
      where: { id: proposal.followUpId },
    });
    expect(followUp.status).toBe('APPROVED');
    expect(followUp.statusError).toBe('SEM_CONEXAO_ATIVA');
    expect(queueMock.enqueueFollowUpNow).not.toHaveBeenCalledWith(proposal.followUpId);
  });

  it('fora da janela de 24h (sem template): aprovado aguardando nova interação', async () => {
    const { tenantId, userId } = await seedTenant('window', { withConnection: true });
    const { contactId } = await seedContact(tenantId, 'c7', { ageMs: 25 * 60 * 60 * 1000 });
    mockDraft();
    const proposal = await proposeFollowUp(tenantId, contactId);
    if (!proposal.ok) throw new Error(proposal.reason);

    const result = await approveFollowUp(tenantId, proposal.followUpId, userId);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.waiting).toBe('FORA_DA_JANELA_24H');

    const followUp = await prisma.followUp.findUniqueOrThrow({
      where: { id: proposal.followUpId },
    });
    expect(followUp.status).toBe('APPROVED');
    expect(followUp.statusError).toBe('FORA_DA_JANELA_24H');
  });

  it('dentro da janela com conexão: enfileira o envio real', async () => {
    const { tenantId, userId } = await seedTenant('send', { withConnection: true });
    const { contactId } = await seedContact(tenantId, 'c8', { ageMs: 60_000 });
    mockDraft();
    const proposal = await proposeFollowUp(tenantId, contactId);
    if (!proposal.ok) throw new Error(proposal.reason);

    queueMock.enqueueFollowUpNow.mockClear();
    const result = await approveFollowUp(tenantId, proposal.followUpId, userId);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.waiting).toBeUndefined();
    expect(queueMock.enqueueFollowUpNow).toHaveBeenCalledWith(proposal.followUpId);

    const decision = await prisma.aiDecision.findUniqueOrThrow({
      where: {
        id:
          (await prisma.followUp.findUniqueOrThrow({ where: { id: proposal.followUpId } }))
            .decisionId ?? '',
      },
    });
    expect(decision.status).toBe('APPROVED');
    expect(decision.decidedById).toBe(userId);
  });

  it('aprovar DRAFT de OUTRO tenant não encontra nada', async () => {
    const tenantA = await seedTenant('iso-a');
    const tenantB = await seedTenant('iso-b');
    const { contactId } = await seedContact(tenantA.tenantId, 'c9');
    mockDraft();
    const proposal = await proposeFollowUp(tenantA.tenantId, contactId);
    if (!proposal.ok) throw new Error(proposal.reason);

    const result = await approveFollowUp(tenantB.tenantId, proposal.followUpId, tenantB.userId);
    expect(result.ok).toBe(false);
  });
});

describe('reject/cancel/retry/reply', () => {
  it('rejeitar cancela sem enviar e registra a decisão', async () => {
    const { tenantId, userId } = await seedTenant('reject');
    const { contactId } = await seedContact(tenantId, 'c10');
    mockDraft();
    const proposal = await proposeFollowUp(tenantId, contactId);
    if (!proposal.ok) throw new Error(proposal.reason);

    const result = await rejectFollowUp(tenantId, proposal.followUpId, userId);
    expect(result.ok).toBe(true);

    const followUp = await prisma.followUp.findUniqueOrThrow({
      where: { id: proposal.followUpId },
    });
    expect(followUp.status).toBe('CANCELLED');
    const decision = await prisma.aiDecision.findUniqueOrThrow({
      where: { id: followUp.decisionId ?? '' },
    });
    expect(decision.status).toBe('REJECTED');
    expect(queueMock.enqueueFollowUpNow).not.toHaveBeenCalledWith(proposal.followUpId);
  });

  it('retry de FAILED dentro da janela re-enfileira (removendo job stale)', async () => {
    const { tenantId, userId } = await seedTenant('retry', { withConnection: true });
    const { contactId } = await seedContact(tenantId, 'c11', { ageMs: 60_000 });
    mockDraft();
    const proposal = await proposeFollowUp(tenantId, contactId);
    if (!proposal.ok) throw new Error(proposal.reason);
    await prisma.followUp.update({
      where: { id: proposal.followUpId },
      data: { status: 'FAILED', statusError: 'FALHA_INTERNA' },
    });

    queueMock.enqueueFollowUpNow.mockClear();
    const result = await retryFollowUp(tenantId, proposal.followUpId, userId);
    expect(result.ok).toBe(true);
    expect(queueMock.removeStaleFollowUpJob).toHaveBeenCalledWith(proposal.followUpId);
    expect(queueMock.enqueueFollowUpNow).toHaveBeenCalledWith(proposal.followUpId);
    const followUp = await prisma.followUp.findUniqueOrThrow({
      where: { id: proposal.followUpId },
    });
    expect(followUp.status).toBe('APPROVED');
    expect(followUp.attempts).toBe(0);
  });

  it('cancelar DRAFT marca CANCELLED e expira a decisão', async () => {
    const { tenantId, userId } = await seedTenant('cancel');
    const { contactId } = await seedContact(tenantId, 'c12');
    mockDraft();
    const proposal = await proposeFollowUp(tenantId, contactId);
    if (!proposal.ok) throw new Error(proposal.reason);

    const result = await cancelFollowUp(tenantId, proposal.followUpId, userId);
    expect(result.ok).toBe(true);
    const followUp = await prisma.followUp.findUniqueOrThrow({
      where: { id: proposal.followUpId },
    });
    expect(followUp.status).toBe('CANCELLED');
  });

  it('resposta do cliente fecha o ciclo: SENT→REPLIED + re-qualificação', async () => {
    const { tenantId } = await seedTenant('reply');
    const { contactId, conversationId } = await seedContact(tenantId, 'c13');
    // sentAt = agora: as mensagens do seed (60s atrás) são ANTERIORES ao
    // envio — ainda sem resposta.
    const followUp = await prisma.followUp.create({
      data: {
        tenantId,
        contactId,
        strategy: 'teste',
        message: 'teste',
        status: 'SENT',
        sentAt: new Date(),
      },
    });

    const replied = await recordFollowUpReply(tenantId, followUp.id);
    expect(replied).toBe(false); // sem resposta ainda

    await prisma.message.create({
      data: {
        conversationId,
        direction: 'INBOUND',
        body: 'pode me ligar amanhã?',
        createdAt: new Date(Date.now() + 1000),
      },
    });
    const repliedAfter = await recordFollowUpReply(tenantId, followUp.id);
    expect(repliedAfter).toBe(true);

    const updated = await prisma.followUp.findUniqueOrThrow({ where: { id: followUp.id } });
    expect(updated.status).toBe('REPLIED');
    expect(updated.repliedAt).not.toBeNull();

    // Re-qualificação disparada (regras — a IA não precisa responder aqui).
    const qualification = await prisma.contactQualification.findFirst({
      where: { tenantId, contactId },
    });
    expect(qualification).not.toBeNull();
  });

  it('opt-out registrado é consultável (gate real do envio)', async () => {
    const { tenantId } = await seedTenant('optcheck');
    const { contactId } = await seedContact(tenantId, 'c14');
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    expect(await isWhatsAppOptedOut(tenantId, contact.phone ?? '')).toBe(false);
    await registerWhatsAppOptOut(tenantId, contact.phone ?? '');
    expect(await isWhatsAppOptedOut(tenantId, contact.phone ?? '')).toBe(true);
  });
});
