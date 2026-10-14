/**
 * Integração do opt-out de marketing no reply-core (auditoria Fase 9):
 * Postgres/Redis REAIS, Graph SEMPRE mockado e caminho DETERMINÍSTICO
 * (o opt-out roda ANTES do LLM — nenhuma chamada de IA aqui). Política da
 * Meta: PARE/SAIR/STOP vale mesmo com a conversa em mãos humanas
 * (HUMAN_ACTIVE/AWAITING_HUMAN) ou apagada — o registro do opt-out e a
 * confirmação NUNCA podem ser engolidos pelos gates de estado.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { encryptSecret } from '@/lib/whatsapp/crypto';
import { isWhatsAppOptedOut, MARKETING_OPT_OUT_REPLY } from '@/lib/whatsapp/marketing-opt-out';
import { processWhatsAppReply } from '@/lib/whatsapp/reply-core';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';

const tenantIds: string[] = [];
let starterPlanId = '';
let scenarioCounter = 0;

const PHONE = '5511900000100';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Scenario = {
  tenantId: string;
  connectionId: string;
  conversationId: string;
  inboundMessageId: string;
  phoneNumberId: string;
  contactPhone: string;
};

/**
 * Cenário: tenant + assinatura ACTIVE + conexão ACTIVE + contato +
 * conversa (status injetável) + inbound com o texto do cenário.
 */
async function seedScenario(opts: {
  conversationStatus: 'HUMAN_ACTIVE' | 'AWAITING_HUMAN' | 'OPEN';
  inboundBody: string;
  deleted?: boolean;
}): Promise<Scenario> {
  scenarioCounter += 1;
  const tenant = await prisma.tenant.create({
    data: {
      slug: `wa-reply-${scenarioCounter}-${runId}`,
      name: 'WA Reply Tenant',
      planId: starterPlanId,
    },
  });
  tenantIds.push(tenant.id);

  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: starterPlanId, status: 'ACTIVE' },
  });

  const phoneNumberId = `wpn-${runId}-${scenarioCounter}`;
  const connection = await prisma.whatsAppConnection.create({
    data: {
      tenantId: tenant.id,
      phoneNumberId,
      businessAccountId: `12${runId.slice(0, 6)}${scenarioCounter}`,
      accessTokenEncrypted: encryptSecret(`EAAG-${runId}`, AUTH_SECRET),
      verifyTokenHash: `verify-${runId}`,
      status: 'ACTIVE',
    },
  });

  const contact = await prisma.contact.create({
    data: { tenantId: tenant.id, name: 'Cliente Opt-out', phone: PHONE, type: 'LEAD' },
  });
  const conversation = await prisma.conversation.create({
    data: {
      tenantId: tenant.id,
      contactId: contact.id,
      status: opts.conversationStatus,
      ...(opts.deleted ? { deletedAt: new Date() } : {}),
    },
  });
  const inbound = await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'INBOUND',
      body: opts.inboundBody,
    },
  });

  return {
    tenantId: tenant.id,
    connectionId: connection.id,
    conversationId: conversation.id,
    inboundMessageId: inbound.id,
    phoneNumberId,
    contactPhone: contact.phone as string,
  };
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar o token da conexão.');
  }
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  closeRealtimePublisher();
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('opt-out de marketing no reply-core (política Meta)', () => {
  it('HUMAN_ACTIVE + "SAIR" → registra opt-out e CONFIRMA, sem tirar a conversa do humano', async () => {
    const scenario = await seedScenario({
      conversationStatus: 'HUMAN_ACTIVE',
      inboundBody: 'SAIR',
    });

    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toContain(scenario.phoneNumberId);
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({ messages: [{ id: `wamid_opt_reply_${runId}` }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await processWhatsAppReply({
      data: {
        connectionId: scenario.connectionId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });
    expect(result.id).toBe(`wamid_opt_reply_${runId}`);

    // A confirmação OBRIGATÓRIA de política saiu (bypass do guard de IA).
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      messaging_product: 'whatsapp',
      to: scenario.contactPhone,
      type: 'text',
      text: { body: MARKETING_OPT_OUT_REPLY },
    });

    // Registro do opt-out (nunca mais campanhas para este telefone).
    expect(await isWhatsAppOptedOut(scenario.tenantId, scenario.contactPhone)).toBe(true);

    // A conversa continua com o humano (a confirmação não disputa o estado).
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversationId },
      select: { status: true },
    });
    expect(conversation.status).toBe('HUMAN_ACTIVE');

    // O OUTBOUND fica no feed do painel.
    const outbound = await prisma.message.count({
      where: { conversationId: scenario.conversationId, direction: 'OUTBOUND' },
    });
    expect(outbound).toBe(1);
  });

  it('AWAITING_HUMAN + "STOP" → registra opt-out e confirma (gates de estado NÃO engolem)', async () => {
    const scenario = await seedScenario({
      conversationStatus: 'AWAITING_HUMAN',
      inboundBody: 'STOP',
    });

    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        posts += 1;
        return jsonResponse({ messages: [{ id: `wamid_opt_stop_${runId}` }] });
      }),
    );

    const result = await processWhatsAppReply({
      data: {
        connectionId: scenario.connectionId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });
    expect(result.id).toBe(`wamid_opt_stop_${runId}`);
    expect(posts).toBe(1);
    expect(await isWhatsAppOptedOut(scenario.tenantId, scenario.contactPhone)).toBe(true);

    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversationId },
      select: { status: true },
    });
    expect(conversation.status).toBe('AWAITING_HUMAN');
  });

  it('conversa APAGADA + "PARE" → registra o opt-out mesmo sem responder (crítico)', async () => {
    const scenario = await seedScenario({
      conversationStatus: 'OPEN',
      inboundBody: 'PARE',
      deleted: true,
    });

    const fetchMock = vi.fn(async () => jsonResponse({ messages: [{ id: 'nunca' }] }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await processWhatsAppReply({
      data: {
        connectionId: scenario.connectionId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });
    expect(result).toEqual({ id: 'skip:deleted' });
    expect(fetchMock).not.toHaveBeenCalled(); // nada a responder (conversa invisível)
    expect(await isWhatsAppOptedOut(scenario.tenantId, scenario.contactPhone)).toBe(true);
  });

  it('HUMAN_ACTIVE + mensagem normal → skip:human-active, sem opt-out e sem envio', async () => {
    const scenario = await seedScenario({
      conversationStatus: 'HUMAN_ACTIVE',
      inboundBody: 'Quero falar com o atendente',
    });

    const fetchMock = vi.fn(async () => jsonResponse({ messages: [{ id: 'nunca' }] }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await processWhatsAppReply({
      data: {
        connectionId: scenario.connectionId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });
    expect(result).toEqual({ id: 'skip:human-active' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await isWhatsAppOptedOut(scenario.tenantId, scenario.contactPhone)).toBe(false);
  });

  it('palavra "pareça" NÃO é opt-out (exige a palavra isolada PARE)', async () => {
    const scenario = await seedScenario({
      conversationStatus: 'HUMAN_ACTIVE',
      inboundBody: 'me pareça confirmar por favor',
    });

    const fetchMock = vi.fn(async () => jsonResponse({ messages: [{ id: 'nunca' }] }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await processWhatsAppReply({
      data: {
        connectionId: scenario.connectionId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });
    expect(result).toEqual({ id: 'skip:human-active' });
    expect(await isWhatsAppOptedOut(scenario.tenantId, scenario.contactPhone)).toBe(false);
  });
});
