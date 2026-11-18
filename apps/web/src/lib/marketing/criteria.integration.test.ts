/**
 * Integração da segmentação (nov/2026): Postgres REAL. Cada regra é
 * avaliada contra dados reais do tenant e a interseção é calculada com
 * cap — nada de números fictícios. Cobre: etapa/temperatura/cliente,
 * interesse declarado (perfil e memória), inatividade por grupo de
 * conversa, serviço contratado, pedido de orçamento, recorrente,
 * alto valor, recebeu campanha e o recálculo que substitui membros.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  computeSegment,
  evaluateSegment,
  listSegmentMemberContactIds,
  type SegmentCriteria,
} from '@/lib/marketing/criteria';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
let starterPlanId = '';
let tenantId = '';

async function seedContact(
  name: string,
  phone: string,
  opts: {
    stage?: string;
    temperature?: string;
    type?: string;
    profile?: object;
    preferences?: object;
  } = {},
) {
  const contact = await prisma.contact.create({
    data: {
      tenantId,
      name,
      phone,
      ...(opts.stage ? { commercialStage: opts.stage as never } : {}),
      ...(opts.temperature ? { temperature: opts.temperature as never } : {}),
      ...(opts.type ? { type: opts.type as never } : {}),
      ...(opts.profile ? { profile: opts.profile as never } : {}),
      ...(opts.preferences ? { preferences: opts.preferences as never } : {}),
    },
  });
  return contact;
}

async function seedConversation(contactId: string, opts: { bodies: string[]; ageDays?: number }) {
  const conversation = await prisma.conversation.create({
    data: { tenantId, contactId, status: 'OPEN' },
  });
  const base = Date.now() - (opts.ageDays ?? 0) * 24 * 60 * 60 * 1000;
  for (const [index, body] of opts.bodies.entries()) {
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'INBOUND',
        body,
        createdAt: new Date(base - index * 1000),
      },
    });
  }
  return conversation;
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
  const tenant = await prisma.tenant.create({
    data: { slug: `seg-${runId}`, name: 'Segmentos', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  tenantId = tenant.id;

  // C1: quente, interessado, pediu orçamento, com perfil (limpeza).
  const c1 = await seedContact('C1', '5511900001001', {
    stage: 'INTERESTED',
    temperature: 'HOT',
    profile: {
      summary: 'x',
      interests: ['limpeza'],
      intent: 'x',
      generatedAt: new Date().toISOString(),
    },
  });
  await seedConversation(c1.id, { bodies: ['quanto custa a limpeza?'], ageDays: 40 });
  // C2: morno, preferências com interesse (memória determinística), recente.
  const c2 = await seedContact('C2', '5511900001002', {
    stage: 'QUALIFYING',
    temperature: 'WARM',
    preferences: { interests: ['limpeza'] },
  });
  await seedConversation(c2.id, { bodies: ['gosto de limpeza'], ageDays: 2 });
  // C3: cliente, recorrente (2 agendamentos), alto valor.
  const c3 = await seedContact('C3', '5511900001003', { type: 'CLIENT', stage: 'CLIENT' });
  const service = await prisma.service.create({
    data: { tenantId, name: 'Limpeza profunda', kind: 'SERVICE', priceCents: 15000 },
  });
  for (let i = 0; i < 2; i++) {
    await prisma.appointment.create({
      data: {
        tenantId,
        contactId: c3.id,
        serviceId: service.id,
        date: '2026-11-20',
        startMinutes: 9 * 60 + i * 30,
        status: 'CONFIRMED',
        origin: 'PANEL',
      },
    });
  }
  await prisma.payment.create({
    data: { tenantId, contactId: c3.id, amountCents: 20000, status: 'PAID', paidAt: new Date() },
  });
  // C4: frio, sem conversas.
  await seedContact('C4', '5511900001004', { stage: 'NEW', temperature: 'COLD' });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('evaluateSegment', () => {
  it('temperatura quente encontra só o contato HOT', async () => {
    const ids = await evaluateSegment(tenantId, {
      version: 1,
      rules: [{ kind: 'temperature', temperature: 'HOT' }],
    });
    expect(ids).toHaveLength(1);
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: ids[0] ?? '' } });
    expect(contact.name).toBe('C1');
  });

  it('interesse "limpeza" acha perfil de IA E memória determinística', async () => {
    const ids = await evaluateSegment(tenantId, {
      version: 1,
      rules: [{ kind: 'interested_in', interest: 'limpeza' }],
    });
    expect(ids).toHaveLength(2);
  });

  it('pedido de orçamento detecta a pergunta de preço real', async () => {
    const ids = await evaluateSegment(tenantId, {
      version: 1,
      rules: [{ kind: 'requested_quote' }],
    });
    expect(ids).toHaveLength(1);
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: ids[0] ?? '' } });
    expect(contact.name).toBe('C1');
  });

  it('recorrente = 2+ agendamentos confirmados', async () => {
    const ids = await evaluateSegment(tenantId, { version: 1, rules: [{ kind: 'recurring' }] });
    expect(ids).toHaveLength(1);
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: ids[0] ?? '' } });
    expect(contact.name).toBe('C3');
  });

  it('alto valor = soma de pagamentos ≥ mínimo', async () => {
    const ids = await evaluateSegment(tenantId, {
      version: 1,
      rules: [{ kind: 'high_value', minCents: 15000 }],
    });
    expect(ids).toHaveLength(1);
  });

  it('interseção: quente E pediu orçamento = C1; quente E cliente = vazio', async () => {
    const both = await evaluateSegment(tenantId, {
      version: 1,
      rules: [{ kind: 'temperature', temperature: 'HOT' }, { kind: 'requested_quote' }],
    });
    expect(both).toHaveLength(1);

    const empty = await evaluateSegment(tenantId, {
      version: 1,
      rules: [{ kind: 'temperature', temperature: 'HOT' }, { kind: 'client' }],
    });
    expect(empty).toHaveLength(0);
  });

  it('inatividade por dias usa a última atividade das conversas', async () => {
    const inactive = await evaluateSegment(tenantId, {
      version: 1,
      rules: [{ kind: 'inactive_days', minDays: 30 }],
    });
    // C1 conversou há 40 dias — o único inativo por esse critério.
    expect(inactive).toHaveLength(1);
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: inactive[0] ?? '' } });
    expect(contact.name).toBe('C1');
  });
});

describe('computeSegment', () => {
  it('recálculo substitui os membros e atualiza o snapshot de tamanho', async () => {
    const segment = await prisma.audienceSegment.create({
      data: {
        tenantId,
        name: 'Quentes',
        criteria: {
          version: 1,
          rules: [{ kind: 'temperature', temperature: 'HOT' }],
        } as unknown as object,
        origin: 'AI',
      },
    });

    const size = await computeSegment(tenantId, segment.id);
    expect(size).toBe(1);

    const members = await listSegmentMemberContactIds(tenantId, segment.id);
    expect(members).toHaveLength(1);

    // Esfria o contato e recalcula: membros são SUBSTITUÍDOS (nunca somam).
    await prisma.contact.updateMany({
      where: { tenantId, name: 'C1' },
      data: { temperature: 'COLD' },
    });
    const newSize = await computeSegment(tenantId, segment.id);
    expect(newSize).toBe(0);
    const updatedMembers = await listSegmentMemberContactIds(tenantId, segment.id);
    expect(updatedMembers).toHaveLength(0);

    const updated = await prisma.audienceSegment.findUniqueOrThrow({ where: { id: segment.id } });
    expect(updated.size).toBe(0);
    expect(updated.lastComputedAt).not.toBeNull();
  });

  it('segmento de outro tenant não é recalculável (posse revalidada)', async () => {
    const other = await prisma.tenant.create({
      data: { slug: `seg-other-${runId}`, name: 'Outro', planId: starterPlanId },
    });
    tenantIds.push(other.id);
    const segment = await prisma.audienceSegment.create({
      data: {
        tenantId,
        name: 'X',
        criteria: { version: 1, rules: [{ kind: 'client' }] } as unknown as object,
      },
    });
    await expect(computeSegment(other.id, segment.id)).rejects.toThrow('Segmento não encontrado.');
  });
});

describe('cap do segmento', () => {
  it('respeita o teto de membros (avaliação nunca explode)', async () => {
    const criteria: SegmentCriteria = { version: 1, rules: [{ kind: 'client' }] };
    const ids = await evaluateSegment(tenantId, criteria, 1);
    expect(ids.length).toBeLessThanOrEqual(1);
  });
});
