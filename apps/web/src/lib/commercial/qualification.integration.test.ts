/**
 * Integração da qualificação comercial (nov/2026): Postgres REAL, LLM
 * SEMPRE mockado (nenhuma rede) e opt-out/agenda reais. Cobre: regras
 * autoritativas (pagamento → CLIENTE + conversão automática do tipo),
 * análise da IA com evidências validadas e promoção NEW→INTERESTED,
 * persistOnlyOnChange (sweep econômico), isolamento por tenant e uso de
 * LLM registrado sob o OWNER.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { qualifyContact, getLatestQualification } from '@/lib/commercial/qualification';
import { transitionContactStage } from '@/lib/commercial/stages';

const providerMock = vi.hoisted(() => ({
  chatCompletion: vi.fn(),
}));
vi.mock('@/lib/ai/provider', () => ({
  getAiProvider: async () => providerMock,
  resolveAiProvider: () => 'deepseek',
}));

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
let starterPlanId = '';

/** Cria tenant + OWNER + contato com conversa/mensagens reais. */
async function seedContactWithMessages(input: {
  suffix: string;
  phone: string;
  messageBodies?: string[];
  messageAgeMs?: number;
}) {
  const tenant = await prisma.tenant.create({
    data: { slug: `qualif-${input.suffix}-${runId}`, name: 'Qualif Tenant', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  const user = await prisma.user.create({
    data: { email: `qualif-${input.suffix}-${runId}@teste.com`, name: 'Dono' },
  });
  await prisma.userTenant.create({
    data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' },
  });
  const contact = await prisma.contact.create({
    data: { tenantId: tenant.id, name: `Contato ${input.suffix}`, phone: input.phone },
  });
  const conversation = await prisma.conversation.create({
    data: { tenantId: tenant.id, contactId: contact.id, status: 'OPEN' },
  });
  const now = Date.now();
  for (const [index, body] of (input.messageBodies ?? []).entries()) {
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'INBOUND',
        body,
        createdAt: new Date(now - (input.messageAgeMs ?? 60_000) - index * 1000),
      },
    });
  }
  return { tenantId: tenant.id, contactId: contact.id, userId: user.id };
}

function validAiResponse(temperature: string, score: number, messageId: string) {
  return {
    content: JSON.stringify({
      temperature,
      score,
      probability: temperature === 'HOT' ? 0.8 : null,
      signals: {
        intent: 'agendar uma limpeza',
        need: 'limpeza profunda',
        interests: ['limpeza'],
        objections: [],
        urgency: 'alta',
      },
      evidence: [{ messageId, quote: 'quanto custa a limpeza?' }],
      justification: 'Perguntou preço e quer marcar — sinal quente.',
    }),
    usage: { promptTokens: 120, completionTokens: 80 },
  };
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('qualifyContact', () => {
  it('regras autoritativas: pagamento converte para CLIENTE + tipo vira CLIENT', async () => {
    const { tenantId, contactId } = await seedContactWithMessages({
      suffix: 'payment',
      phone: '5511900000001',
      messageBodies: ['quero um orçamento'],
    });
    await prisma.payment.create({
      data: { tenantId, contactId, amountCents: 15000, status: 'PAID' },
    });

    const result = await qualifyContact(tenantId, contactId, { useAi: false });

    expect(result.source).toBe('RULES');
    expect(result.stage).toBe('CLIENT');
    expect(result.stageChanged).toBe(true);
    expect(result.temperature).toBe('HOT');

    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    expect(contact.commercialStage).toBe('CLIENT');
    expect(contact.type).toBe('CLIENT'); // conversão automática Lead→Cliente
    const event = await prisma.contactStageEvent.findFirst({
      where: { tenantId, contactId },
      orderBy: { createdAt: 'desc' },
    });
    expect(event?.toStage).toBe('CLIENT');
    expect(event?.reason).toBe('payment');
  });

  it('IA com evidências reais promove NEW→INTERESTED e grava histórico', async () => {
    const { tenantId, contactId } = await seedContactWithMessages({
      suffix: 'ai',
      phone: '5511900000002',
      messageBodies: ['quanto custa a limpeza?', 'quero marcar essa semana'],
    });
    const messages = await prisma.message.findMany({
      where: { conversation: { contactId } },
      select: { id: true },
    });
    providerMock.chatCompletion.mockResolvedValue(
      validAiResponse('HOT', 85, messages[messages.length - 1]?.id ?? ''),
    );

    const result = await qualifyContact(tenantId, contactId, { useAi: true });

    expect(result.source).toBe('AI');
    expect(result.stage).toBe('INTERESTED');
    expect(result.stageChanged).toBe(true);
    expect(result.temperature).toBe('HOT');
    expect(result.score).toBe(85);
    expect(result.probability).toBe(0.8);

    const qualification = await getLatestQualification(tenantId, contactId);
    expect(qualification?.source).toBe('AI');
    expect(qualification?.evidence).toHaveLength(1);
    expect(qualification?.evidence[0]?.quote).toBe('quanto custa a limpeza?');

    // Uso de LLM registrado sob o OWNER (nunca sem dono).
    const usage = await prisma.aIUsage.findFirst({ where: { tenantId } });
    expect(usage).not.toBeNull();
    expect(usage?.completionTokens).toBe(80);
  });

  it('regra autoritativa não é sobrescrita pela IA (CLIENTE permanece)', async () => {
    const { tenantId, contactId } = await seedContactWithMessages({
      suffix: 'force',
      phone: '5511900000003',
      messageBodies: ['quero agendar'],
    });
    await prisma.payment.create({
      data: { tenantId, contactId, amountCents: 5000, status: 'PAID' },
    });
    providerMock.chatCompletion.mockResolvedValue(validAiResponse('COLD', 10, 'nope'));

    const result = await qualifyContact(tenantId, contactId, { useAi: true });

    expect(result.stage).toBe('CLIENT'); // regra vence — a IA nem é chamada
    expect(result.temperature).toBe('HOT');
  });

  it('persistOnlyOnChange: nada mudou e já há qualificação → NONE (sem linha nova)', async () => {
    const { tenantId, contactId } = await seedContactWithMessages({
      suffix: 'idempotent',
      phone: '5511900000004',
      messageBodies: ['oi'],
    });

    await qualifyContact(tenantId, contactId, { useAi: false });
    const before = await prisma.contactQualification.count({ where: { tenantId, contactId } });

    const result = await qualifyContact(tenantId, contactId, {
      useAi: false,
      persistOnlyOnChange: true,
    });
    expect(result.source).toBe('NONE');
    const after = await prisma.contactQualification.count({ where: { tenantId, contactId } });
    expect(after).toBe(before);
  });

  it('isolamento: contato de outro tenant lança erro (nunca qualifica alheio)', async () => {
    const tenantA = await seedContactWithMessages({ suffix: 'iso-a', phone: '5511900000005' });
    const tenantB = await seedContactWithMessages({ suffix: 'iso-b', phone: '5511900000006' });

    await expect(qualifyContact(tenantB.tenantId, tenantA.contactId)).rejects.toThrow(
      'Contato não encontrado.',
    );
  });
});

describe('transitionContactStage', () => {
  it('etapa igual é no-op (sem evento duplicado)', async () => {
    const { tenantId, contactId } = await seedContactWithMessages({
      suffix: 'noop',
      phone: '5511900000007',
    });
    const first = await transitionContactStage({
      tenantId,
      contactId,
      toStage: 'INTERESTED',
      reason: 'test',
    });
    expect(first.changed).toBe(true);
    const second = await transitionContactStage({
      tenantId,
      contactId,
      toStage: 'INTERESTED',
      reason: 'test',
    });
    expect(second.changed).toBe(false);
    const events = await prisma.contactStageEvent.count({ where: { tenantId, contactId } });
    expect(events).toBe(1);
  });
});
